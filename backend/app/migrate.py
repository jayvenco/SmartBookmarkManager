"""Tiny additive migrations: `create_all` never alters existing tables, so new columns are added here."""

from sqlalchemy.exc import OperationalError

ADDED_COLUMNS = {
    "bookmarks": [
        ("starred", "BOOLEAN NOT NULL DEFAULT 0"),
        ("pinned", "BOOLEAN NOT NULL DEFAULT 0"),
        ("image", "TEXT NOT NULL DEFAULT ''"),
        ("boards", "JSON NOT NULL DEFAULT '[]'"),
        ("ai_tags", "JSON NOT NULL DEFAULT '[]'"),
        ("summary", "TEXT NOT NULL DEFAULT ''"),
        ("preview_at", "BIGINT NOT NULL DEFAULT 0"),
        ("archived_at", "BIGINT NOT NULL DEFAULT 0"),
        ("kind", "VARCHAR(8) NOT NULL DEFAULT 'link'"),
        ("file_name", "TEXT NOT NULL DEFAULT ''"),
        ("file_mime", "VARCHAR(100) NOT NULL DEFAULT ''"),
        ("file_size", "INTEGER NOT NULL DEFAULT 0"),
    ],
}


def migrate(engine) -> None:
    with engine.begin() as conn:
        for table, columns in ADDED_COLUMNS.items():
            existing = {row[1] for row in conn.exec_driver_sql(f"PRAGMA table_info({table})")}
            if not existing:
                continue  # table does not exist yet; create_all makes it complete
            for name, ddl in columns:
                if name not in existing:
                    try:
                        conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {name} {ddl}")
                    except OperationalError as e:  # another process added it a moment ago
                        if "duplicate column" not in str(e):
                            raise
