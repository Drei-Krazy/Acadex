/**
 * Ensures admin login exists and every row in `faculty` has a linked faculty portal user.
 * Faculty accounts: username prof.<lastname> (from display name), password 1234 by default.
 * Run from project root:  node scripts/ensure-login-users.js
 * Requires: MySQL running, .env DB_* matching XAMPP (see .env.example).
 */
require("dotenv").config();
const mysql = require("mysql2/promise");
const bcrypt = require("bcryptjs");

const HASH_1234 = bcrypt.hashSync("1234", 10);

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return rows.length > 0;
}

/** e.g. "Dr. Grace Hopper" -> "hopper", "Prof Juan Dela Cruz" -> "cruz" */
function lastNameSlug(name) {
  const cleaned = String(name || "")
    .replace(/^Dr\.?\s*/i, "")
    .replace(/^Prof\.?\s*/i, "")
    .trim();
  const parts = cleaned.split(/\s+/).filter(Boolean);
  const last = (parts[parts.length - 1] || "faculty").toLowerCase();
  return last.replace(/[^a-z0-9]/g, "") || "faculty";
}

async function nextAvailableUsername(conn, base) {
  let candidate = base;
  for (let n = 0; n < 200; n++) {
    const [rows] = await conn.query("SELECT id FROM users WHERE username = ?", [candidate]);
    if (!rows.length) return candidate;
    candidate = `${base}${n + 2}`;
  }
  throw new Error(`Could not allocate username for base ${base}`);
}

async function main() {
  const pool = mysql.createPool({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD !== undefined ? process.env.DB_PASSWORD : "",
    database: process.env.DB_NAME || "acadex_db",
  });

  const conn = await pool.getConnection();
  try {
    if (!(await columnExists(conn, "users", "faculty_id"))) {
      await conn.query("ALTER TABLE users ADD COLUMN faculty_id INT UNSIGNED NULL AFTER role");
      try {
        await conn.query(
          "ALTER TABLE users ADD CONSTRAINT fk_users_faculty FOREIGN KEY (faculty_id) REFERENCES faculty (id) ON DELETE SET NULL"
        );
      } catch (e) {
        if (e.code !== "ER_DUP_KEYNAME" && e.code !== "ER_CANT_CREATE_TABLE" && e.code !== "ER_CANNOT_ADD_FOREIGN") {
          throw e;
        }
      }
      console.log("Added users.faculty_id");
    }

    if (!(await columnExists(conn, "schedule_events", "is_finalized"))) {
      await conn.query(
        "ALTER TABLE schedule_events ADD COLUMN is_finalized TINYINT(1) NOT NULL DEFAULT 0 AFTER color_index"
      );
      await conn.query("UPDATE schedule_events SET is_finalized = 1");
      console.log("Added schedule_events.is_finalized (existing rows marked published)");
    }

    await conn.query(
      `INSERT INTO users (username, password_hash, role, faculty_id) VALUES ('admin', ?, 'admin', NULL)
       ON DUPLICATE KEY UPDATE password_hash = VALUES(password_hash), role = VALUES(role), faculty_id = NULL`,
      [HASH_1234]
    );

    const [facultyRows] = await conn.query(
      "SELECT id, name FROM faculty ORDER BY id"
    );

    const lines = [];
    for (const f of facultyRows) {
      const [linked] = await conn.query(
        "SELECT id, username FROM users WHERE faculty_id = ? AND role = 'faculty' LIMIT 1",
        [f.id]
      );
      if (linked.length) {
        await conn.query("UPDATE users SET role = 'faculty' WHERE id = ? AND role != 'admin'", [linked[0].id]);
        lines.push(`  ${linked[0].username}  →  ${f.name} (faculty #${f.id}, existing — password unchanged)`);
        continue;
      }

      const slug = lastNameSlug(f.name);
      const base = `prof.${slug}`;
      const username = await nextAvailableUsername(conn, base);
      await conn.query(
        `INSERT INTO users (username, password_hash, role, faculty_id) VALUES (?, ?, 'faculty', ?)`,
        [username, HASH_1234, f.id]
      );
      lines.push(`  ${username} / 1234  →  ${f.name} (faculty #${f.id}, new)`);
    }

    console.log("Done.\n");
    console.log("Registrar:");
    console.log("  admin / 1234\n");
    console.log("Faculty portal (schedules + printable timetable only):");
    for (const line of lines) {
      console.log(line);
    }
    console.log("\nFaculty should change passwords after first login in production.");
  } finally {
    conn.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err.message || err);
  process.exit(1);
});
