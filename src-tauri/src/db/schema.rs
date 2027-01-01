use crate::utils::lowercase_hex;
use rusqlite::Connection;
use sha2::{Digest, Sha256};

const CURRENT_VERSION: i32 = 14;

pub fn run_migrations(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_version (
            version INTEGER NOT NULL
        );",
    )?;

    let version: i32 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_version",
            [],
            |row| row.get(0),
        )
        .unwrap_or(0);

    if version > CURRENT_VERSION {
        return Err(rusqlite::Error::InvalidQuery);
    }

    if version < CURRENT_VERSION {
        let tx = conn.unchecked_transaction()?;
        if version < 1 {
            migrate_v1(&tx)?;
        }
        if version < 2 {
            migrate_v2(&tx)?;
        }
        if version < 3 {
            migrate_v3(&tx)?;
        }
        if version < 4 {
            migrate_v4(&tx)?;
        }
        if version < 5 {
            migrate_v5(&tx)?;
        }
        if version < 6 {
            migrate_v6(&tx)?;
        }
        if version < 7 {
            migrate_v7(&tx)?;
        }
        if version < 8 {
            migrate_v8(&tx)?;
        }
        if version < 9 {
            migrate_v9(&tx)?;
        }
        if version < 10 {
            migrate_v10(&tx)?;
        }
        if version < 11 {
            migrate_v11(&tx)?;
        }
        if version < 12 {
            migrate_v12(&tx)?;
        }
        if version < 13 {
            migrate_v13(&tx)?;
        }
        if version < 14 {
            migrate_v14(&tx)?;
        }
        tx.execute("DELETE FROM schema_version", [])?;
        tx.execute(
            "INSERT INTO schema_version (version) VALUES (?1)",
            [CURRENT_VERSION],
        )?;
        tx.commit()?;
    }

    Ok(())
}

/// Retires the table that only the removed research page used. Step 13 stays as it was, so
/// databases at any older version still upgrade in order. An empty table is dropped. One that
/// holds saved trust decisions is kept under a legacy name, so nothing a person stored is lost.
fn migrate_v14(conn: &Connection) -> Result<(), rusqlite::Error> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'research_authority_trust')",
        [],
        |row| row.get(0),
    )?;
    if !exists {
        return Ok(());
    }
    let rows: i64 = conn.query_row("SELECT COUNT(*) FROM research_authority_trust", [], |row| {
        row.get(0)
    })?;
    if rows == 0 {
        conn.execute_batch("DROP TABLE research_authority_trust;")
    } else {
        conn.execute_batch(
            "ALTER TABLE research_authority_trust RENAME TO research_authority_trust_legacy;",
        )
    }
}

fn migrate_v13(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE research_authority_trust (
            key_fingerprint TEXT PRIMARY KEY NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('trusted', 'revoked')),
            provenance TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );",
    )
}

fn migrate_v12(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE protected_project_identity_configuration (
            project_id TEXT PRIMARY KEY NOT NULL,
            locator_digest TEXT NOT NULL,
            configured_at TEXT NOT NULL,
            keychain_service TEXT NOT NULL,
            binding_schema TEXT NOT NULL,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
        CREATE UNIQUE INDEX idx_protected_project_identity_locator
            ON protected_project_identity_configuration(locator_digest);",
    )
}

fn migrate_v11(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE protected_trust_checkpoint_configuration (
            project_id TEXT PRIMARY KEY NOT NULL,
            configured_at TEXT NOT NULL,
            keychain_service TEXT NOT NULL,
            checkpoint_schema TEXT NOT NULL,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );",
    )
}

fn migrate_v10(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE recovery_authorities (
            project_id TEXT NOT NULL,
            key_fingerprint TEXT NOT NULL,
            signer_identity TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('authorized', 'revoked')),
            provenance TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (project_id, key_fingerprint),
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
        CREATE TABLE trust_policy_imports (
            project_id TEXT NOT NULL,
            payload_sha256 TEXT NOT NULL,
            package_signer_fingerprint TEXT NOT NULL,
            destination_revision_before TEXT NOT NULL,
            destination_revision_after TEXT NOT NULL,
            imported_at TEXT NOT NULL,
            PRIMARY KEY (project_id, payload_sha256),
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_trust_policy_import_authority
            ON trust_policy_imports(project_id, package_signer_fingerprint, imported_at);",
    )
}

fn advancement_receipt_digest(fields: &[&str]) -> String {
    let mut hasher = Sha256::new();
    for field in fields {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    lowercase_hex(hasher.finalize())
}

fn migrate_v9(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "ALTER TABLE trust_anchor_advancements ADD COLUMN previous_receipt_digest TEXT NOT NULL DEFAULT '';
         ALTER TABLE trust_anchor_advancements ADD COLUMN receipt_digest TEXT NOT NULL DEFAULT '';",
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, source_project_id, package_signer_fingerprint,
                previous_head_digest, previous_event_count, advanced_head_digest,
                advanced_event_count, payload_sha256, provenance, advanced_at
         FROM trust_anchor_advancements
         ORDER BY project_id, source_project_id, package_signer_fingerprint,
                  previous_event_count, advanced_event_count, advanced_at, id",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, i64>(5)?,
                row.get::<_, String>(6)?,
                row.get::<_, i64>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, String>(10)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    let mut scope = (String::new(), String::new(), String::new());
    let mut previous = String::new();
    for (
        id,
        project,
        source,
        signer,
        old_head,
        old_count,
        new_head,
        new_count,
        payload,
        provenance,
        at,
    ) in rows
    {
        let next_scope = (project.clone(), source.clone(), signer.clone());
        if next_scope != scope {
            scope = next_scope;
            previous.clear();
        }
        let digest = advancement_receipt_digest(&[
            &previous,
            &id,
            &project,
            &source,
            &signer,
            &old_head,
            &old_count.to_string(),
            &new_head,
            &new_count.to_string(),
            &payload,
            &provenance,
            &at,
        ]);
        conn.execute(
            "UPDATE trust_anchor_advancements SET previous_receipt_digest = ?1, receipt_digest = ?2 WHERE id = ?3",
            rusqlite::params![previous, digest, id],
        )?;
        previous = digest;
    }
    Ok(())
}

fn migrate_v8(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE trust_anchor_advancements (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL,
            source_project_id TEXT NOT NULL,
            package_signer_fingerprint TEXT NOT NULL,
            previous_head_digest TEXT NOT NULL,
            previous_event_count INTEGER NOT NULL,
            advanced_head_digest TEXT NOT NULL,
            advanced_event_count INTEGER NOT NULL,
            payload_sha256 TEXT NOT NULL,
            provenance TEXT NOT NULL,
            advanced_at TEXT NOT NULL,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_trust_anchor_advancements_scope
          ON trust_anchor_advancements(project_id, source_project_id, package_signer_fingerprint, advanced_at);",
    )
}

fn migrate_v7(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE trust_anchor_witnesses (
            project_id TEXT NOT NULL,
            source_project_id TEXT NOT NULL,
            package_signer_fingerprint TEXT NOT NULL,
            history_head_digest TEXT NOT NULL,
            history_event_count INTEGER NOT NULL,
            payload_sha256 TEXT NOT NULL,
            witnessed_at TEXT NOT NULL,
            PRIMARY KEY (project_id, source_project_id, package_signer_fingerprint),
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );",
    )
}

fn migrate_v6(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "ALTER TABLE signer_trust_history ADD COLUMN previous_digest TEXT NOT NULL DEFAULT '';
         ALTER TABLE signer_trust_history ADD COLUMN event_digest TEXT NOT NULL DEFAULT '';",
    )?;
    let mut stmt = conn.prepare(
        "SELECT id, project_id, key_fingerprint, signer_identity, status, provenance, recorded_at
         FROM signer_trust_history ORDER BY project_id, rowid",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, String>(6)?,
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    drop(stmt);
    let mut project = String::new();
    let mut previous = String::new();
    for (id, project_id, fingerprint, identity, status, provenance, recorded_at) in rows {
        if project != project_id {
            project.clone_from(&project_id);
            previous.clear();
        }
        let digest = history_digest(
            &previous,
            &id,
            &project_id,
            &fingerprint,
            &identity,
            &status,
            &provenance,
            &recorded_at,
        );
        conn.execute(
            "UPDATE signer_trust_history SET previous_digest = ?2, event_digest = ?3 WHERE id = ?1",
            rusqlite::params![id, previous, digest],
        )?;
        previous = digest;
    }
    Ok(())
}

// Each argument is one field of the digest, in the order it is hashed.
#[allow(clippy::too_many_arguments)]
fn history_digest(
    previous: &str,
    id: &str,
    project: &str,
    fingerprint: &str,
    identity: &str,
    status: &str,
    provenance: &str,
    recorded_at: &str,
) -> String {
    let fields = [
        previous,
        id,
        project,
        fingerprint,
        identity,
        status,
        provenance,
        recorded_at,
    ];
    let mut hasher = Sha256::new();
    for field in fields {
        hasher.update((field.len() as u64).to_be_bytes());
        hasher.update(field.as_bytes());
    }
    lowercase_hex(hasher.finalize())
}

fn migrate_v5(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE signer_trust (
            project_id TEXT NOT NULL,
            key_fingerprint TEXT NOT NULL,
            signer_identity TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('trusted', 'revoked')),
            provenance TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (project_id, key_fingerprint),
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
        CREATE TABLE signer_trust_history (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL,
            key_fingerprint TEXT NOT NULL,
            signer_identity TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('trusted', 'revoked')),
            provenance TEXT NOT NULL,
            recorded_at TEXT NOT NULL,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );
        CREATE INDEX idx_signer_trust_history_project
            ON signer_trust_history(project_id, recorded_at);",
    )
}

fn migrate_v4(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "ALTER TABLE test_results ADD COLUMN provenance_digest TEXT NOT NULL DEFAULT '';",
    )?;
    Ok(())
}

fn migrate_v3(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "ALTER TABLE test_results ADD COLUMN execution_controls_json TEXT NOT NULL DEFAULT '{}';",
    )?;
    Ok(())
}

fn migrate_v2(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "ALTER TABLE requirements ADD COLUMN content_fingerprint TEXT NOT NULL DEFAULT '';
         ALTER TABLE requirements ADD COLUMN source_line_start INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE requirements ADD COLUMN source_line_end INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE alignment_reports ADD COLUMN verified_requirements INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE alignment_reports ADD COLUMN partial_requirements INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE alignment_reports ADD COLUMN failed_requirements INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE alignment_reports ADD COLUMN unknown_requirements INTEGER NOT NULL DEFAULT 0;
         ALTER TABLE alignment_reports ADD COLUMN evidence_digest TEXT NOT NULL DEFAULT '';
         ALTER TABLE alignment_reports ADD COLUMN checked_languages_json TEXT NOT NULL DEFAULT '[]';
         ALTER TABLE alignment_reports ADD COLUMN skipped_languages_json TEXT NOT NULL DEFAULT '[]';
         ALTER TABLE alignment_reports ADD COLUMN diagnostics_json TEXT NOT NULL DEFAULT '[]';

         CREATE TABLE requirement_alignments (
             report_id TEXT NOT NULL,
             requirement_id TEXT NOT NULL,
             classification TEXT NOT NULL,
             reason TEXT NOT NULL,
             details_json TEXT NOT NULL,
             sort_index INTEGER NOT NULL,
             PRIMARY KEY (report_id, requirement_id),
             FOREIGN KEY (report_id) REFERENCES alignment_reports(id) ON DELETE CASCADE,
             FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
         );
         CREATE INDEX idx_requirement_alignments_report_id
             ON requirement_alignments(report_id, sort_index);",
    )?;
    Ok(())
}

fn migrate_v1(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS projects (
            id TEXT PRIMARY KEY NOT NULL,
            name TEXT NOT NULL,
            codebase_path TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS specs (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL,
            filename TEXT NOT NULL,
            content TEXT NOT NULL,
            parsed_at TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS requirements (
            id TEXT PRIMARY KEY NOT NULL,
            spec_id TEXT NOT NULL,
            section TEXT NOT NULL,
            description TEXT NOT NULL,
            req_type TEXT NOT NULL DEFAULT 'functional',
            priority TEXT NOT NULL DEFAULT 'medium',
            FOREIGN KEY (spec_id) REFERENCES specs(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS generated_tests (
            id TEXT PRIMARY KEY NOT NULL,
            requirement_id TEXT NOT NULL,
            framework TEXT NOT NULL,
            code TEXT NOT NULL,
            generation_mode TEXT NOT NULL,
            file_path TEXT,
            created_at TEXT NOT NULL,
            FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS test_results (
            id TEXT PRIMARY KEY NOT NULL,
            generated_test_id TEXT NOT NULL,
            status TEXT NOT NULL,
            execution_time_ms INTEGER NOT NULL DEFAULT 0,
            stdout TEXT NOT NULL DEFAULT '',
            stderr TEXT NOT NULL DEFAULT '',
            executed_at TEXT NOT NULL,
            FOREIGN KEY (generated_test_id) REFERENCES generated_tests(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS alignment_reports (
            id TEXT PRIMARY KEY NOT NULL,
            project_id TEXT NOT NULL,
            coverage_percent REAL NOT NULL DEFAULT 0.0,
            total_requirements INTEGER NOT NULL DEFAULT 0,
            covered_requirements INTEGER NOT NULL DEFAULT 0,
            generated_at TEXT NOT NULL,
            FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS alignment_mismatches (
            id TEXT PRIMARY KEY NOT NULL,
            report_id TEXT NOT NULL,
            requirement_id TEXT NOT NULL,
            spec_section TEXT NOT NULL,
            code_element TEXT,
            mismatch_type TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT '',
            FOREIGN KEY (report_id) REFERENCES alignment_reports(id) ON DELETE CASCADE,
            FOREIGN KEY (requirement_id) REFERENCES requirements(id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS idx_specs_project_id ON specs(project_id);
        CREATE INDEX IF NOT EXISTS idx_requirements_spec_id ON requirements(spec_id);
        CREATE INDEX IF NOT EXISTS idx_generated_tests_requirement_id ON generated_tests(requirement_id);
        CREATE INDEX IF NOT EXISTS idx_test_results_generated_test_id ON test_results(generated_test_id);
        CREATE INDEX IF NOT EXISTS idx_alignment_reports_project_id ON alignment_reports(project_id);
        CREATE INDEX IF NOT EXISTS idx_alignment_mismatches_report_id ON alignment_mismatches(report_id);"
    )?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn persisted_advancement_receipt_digest_matches_sha2_0_10_golden() {
        assert_eq!(
            advancement_receipt_digest(&[
                "project",
                "source",
                "signer",
                "old",
                "1",
                "new",
                "2",
                "payload",
                "verified locally",
                "2026-07-11T00:00:00Z",
            ]),
            "ab7bede687f40bd2c46e75897df656cb46562cd6fa6fd47f28dc7666f9f8aa7d"
        );
    }

    #[test]
    fn fresh_database_reaches_evidence_schema() {
        let conn = Connection::open_in_memory().expect("database");
        run_migrations(&conn).expect("migrations");
        let version: i32 = conn
            .query_row("SELECT MAX(version) FROM schema_version", [], |row| {
                row.get(0)
            })
            .expect("version");
        assert_eq!(version, CURRENT_VERSION);
        conn.prepare(
            "SELECT content_fingerprint, source_line_start, source_line_end FROM requirements",
        )
        .expect("requirement evidence columns");
        conn.prepare("SELECT evidence_digest, checked_languages_json FROM alignment_reports")
            .expect("report evidence columns");
        conn.prepare("SELECT details_json FROM requirement_alignments")
            .expect("alignment evidence table");
        conn.prepare("SELECT execution_controls_json FROM test_results")
            .expect("typed execution controls");
        conn.prepare("SELECT provenance_digest FROM test_results")
            .expect("execution provenance digest");
        conn.prepare("SELECT status, provenance FROM signer_trust")
            .expect("signer trust policy");
        conn.prepare("SELECT recorded_at, previous_digest, event_digest FROM signer_trust_history")
            .expect("signer trust history");
        conn.prepare("SELECT history_head_digest, history_event_count FROM trust_anchor_witnesses")
            .expect("trust anchor witness ledger");
        conn.prepare("SELECT previous_head_digest, advanced_head_digest, provenance, previous_receipt_digest, receipt_digest FROM trust_anchor_advancements")
            .expect("trust anchor advancement receipts");
        conn.prepare("SELECT status, provenance FROM recovery_authorities")
            .expect("destination recovery authorities");
        conn.prepare("SELECT destination_revision_before, destination_revision_after FROM trust_policy_imports")
            .expect("replay and destination revision ledger");
        conn.prepare("SELECT configured_at, keychain_service, checkpoint_schema FROM protected_trust_checkpoint_configuration")
            .expect("protected checkpoint configuration marker");
        conn.prepare("SELECT locator_digest, keychain_service, binding_schema FROM protected_project_identity_configuration")
            .expect("protected project identity marker");
    }

    #[test]
    fn version_eight_upgrade_backfills_advancement_receipt_chain() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch("CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (8);")
            .expect("version table");
        for migration in [
            migrate_v1, migrate_v2, migrate_v3, migrate_v4, migrate_v5, migrate_v6, migrate_v7,
            migrate_v8,
        ] {
            migration(&conn).expect("legacy migration");
        }
        conn.execute(
            "INSERT INTO projects VALUES ('project', 'Project', '/tmp/project', 'now', 'now')",
            [],
        )
        .expect("project");
        conn.execute(
            "INSERT INTO trust_anchor_advancements VALUES
             ('receipt', 'project', 'source', 'signer', 'old', 1, 'new', 2, 'payload', 'verified locally', 'now')",
            [],
        )
        .expect("legacy receipt");
        run_migrations(&conn).expect("upgrade");
        let (previous, digest): (String, String) = conn
            .query_row(
                "SELECT previous_receipt_digest, receipt_digest FROM trust_anchor_advancements",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .expect("backfilled receipt");
        assert!(previous.is_empty());
        assert_eq!(digest.len(), 64);
    }

    #[test]
    fn version_one_upgrade_preserves_existing_requirements_as_untrusted() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch("CREATE TABLE schema_version (version INTEGER NOT NULL); INSERT INTO schema_version VALUES (1);")
            .expect("version table");
        migrate_v1(&conn).expect("v1 schema");
        conn.execute(
            "INSERT INTO projects VALUES ('project', 'Project', '/tmp/project', 'now', 'now')",
            [],
        )
        .expect("project");
        conn.execute(
            "INSERT INTO specs VALUES ('spec', 'project', 'spec.md', 'content', NULL, 'now')",
            [],
        )
        .expect("spec");
        conn.execute("INSERT INTO requirements (id, spec_id, section, description, req_type, priority) VALUES ('legacy', 'spec', 'Requirements', 'Legacy requirement', 'functional', 'medium')", [])
            .expect("legacy requirement");

        run_migrations(&conn).expect("upgrade");
        let row: (String, i64) = conn.query_row(
            "SELECT content_fingerprint, source_line_start FROM requirements WHERE id = 'legacy'",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        ).expect("legacy evidence defaults");
        assert_eq!(row, (String::new(), 0));
    }

    #[test]
    fn version_eleven_upgrade_preserves_checkpoint_marker_without_inventing_identity_trust() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(
            "CREATE TABLE schema_version (version INTEGER NOT NULL);
             INSERT INTO schema_version VALUES (11);",
        )
        .expect("version table");
        for migration in [
            migrate_v1,
            migrate_v2,
            migrate_v3,
            migrate_v4,
            migrate_v5,
            migrate_v6,
            migrate_v7,
            migrate_v8,
            migrate_v9,
            migrate_v10,
            migrate_v11,
        ] {
            migration(&conn).expect("legacy migration");
        }
        conn.execute(
            "INSERT INTO projects VALUES ('project', 'Project', '/tmp/project', 'now', 'now')",
            [],
        )
        .expect("project");
        conn.execute(
            "INSERT INTO protected_trust_checkpoint_configuration
             VALUES ('project', 'now', 'checkpoint-service', 'checkpoint-schema')",
            [],
        )
        .expect("legacy checkpoint marker");

        run_migrations(&conn).expect("upgrade");
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM protected_trust_checkpoint_configuration",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            1
        );
        assert_eq!(
            conn.query_row(
                "SELECT COUNT(*) FROM protected_project_identity_configuration",
                [],
                |row| row.get::<_, i64>(0),
            )
            .unwrap(),
            0
        );
    }

    #[test]
    fn version_thirteen_upgrade_drops_research_table_and_keeps_saved_work() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(
            "CREATE TABLE schema_version (version INTEGER NOT NULL);
             INSERT INTO schema_version VALUES (0);",
        )
        .expect("version table");
        for migration in [
            migrate_v1,
            migrate_v2,
            migrate_v3,
            migrate_v4,
            migrate_v5,
            migrate_v6,
            migrate_v7,
            migrate_v8,
            migrate_v9,
            migrate_v10,
            migrate_v11,
            migrate_v12,
            migrate_v13,
        ] {
            migration(&conn).expect("legacy migration");
        }
        conn.execute("DELETE FROM schema_version", [])
            .expect("reset");
        conn.execute("INSERT INTO schema_version VALUES (13)", [])
            .expect("mark version thirteen");
        conn.execute(
            "INSERT INTO projects VALUES ('project', 'Project', '/tmp/project', 'now', 'now')",
            [],
        )
        .expect("project");
        conn.execute(
            "INSERT INTO alignment_reports (id, project_id, coverage_percent, total_requirements, covered_requirements, generated_at) VALUES ('report', 'project', 50.0, 2, 1, 'now')",
            [],
        )
        .expect("report");

        run_migrations(&conn).expect("upgrade");

        let version: i32 = conn
            .query_row("SELECT MAX(version) FROM schema_version", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(version, CURRENT_VERSION);
        assert!(conn
            .prepare("SELECT status FROM research_authority_trust")
            .is_err());
        let projects: i64 = conn
            .query_row("SELECT COUNT(*) FROM projects", [], |row| row.get(0))
            .unwrap();
        let reports: i64 = conn
            .query_row("SELECT COUNT(*) FROM alignment_reports", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!((projects, reports), (1, 1));
    }

    #[test]
    fn version_thirteen_upgrade_keeps_saved_research_trust_decisions() {
        let conn = Connection::open_in_memory().expect("database");
        conn.execute_batch(
            "CREATE TABLE schema_version (version INTEGER NOT NULL);
             INSERT INTO schema_version VALUES (0);",
        )
        .expect("version table");
        for migration in [
            migrate_v1,
            migrate_v2,
            migrate_v3,
            migrate_v4,
            migrate_v5,
            migrate_v6,
            migrate_v7,
            migrate_v8,
            migrate_v9,
            migrate_v10,
            migrate_v11,
            migrate_v12,
            migrate_v13,
        ] {
            migration(&conn).expect("legacy migration");
        }
        conn.execute("DELETE FROM schema_version", [])
            .expect("reset");
        conn.execute("INSERT INTO schema_version VALUES (13)", [])
            .expect("mark version thirteen");
        conn.execute(
            "INSERT INTO research_authority_trust VALUES ('fp-1', 'revoked', 'local decision', '2026-09-01T00:00:00Z')",
            [],
        )
        .expect("saved revocation");

        run_migrations(&conn).expect("upgrade");

        let saved: (String, String, String, String) = conn
            .query_row(
                "SELECT key_fingerprint, status, provenance, updated_at FROM research_authority_trust_legacy",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .expect("saved decision survives");
        assert_eq!(
            saved,
            (
                "fp-1".to_string(),
                "revoked".to_string(),
                "local decision".to_string(),
                "2026-09-01T00:00:00Z".to_string()
            )
        );
        assert!(conn
            .prepare("SELECT status FROM research_authority_trust")
            .is_err());
    }

    #[test]
    fn future_schema_and_interrupted_migration_fail_closed() {
        let future = Connection::open_in_memory().expect("future database");
        future
            .execute_batch(
                "CREATE TABLE schema_version (version INTEGER NOT NULL);
                 INSERT INTO schema_version VALUES (15);",
            )
            .expect("future version");
        assert!(run_migrations(&future).is_err());
        let version: i32 = future
            .query_row("SELECT MAX(version) FROM schema_version", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(version, 15);

        let interrupted = Connection::open_in_memory().expect("interrupted database");
        interrupted
            .execute_batch(
                "CREATE TABLE schema_version (version INTEGER NOT NULL);
                 INSERT INTO schema_version VALUES (9);",
            )
            .expect("version nine");
        for migration in [
            migrate_v1, migrate_v2, migrate_v3, migrate_v4, migrate_v5, migrate_v6, migrate_v7,
            migrate_v8, migrate_v9,
        ] {
            migration(&interrupted).expect("legacy migration");
        }
        interrupted
            .execute_batch("CREATE TABLE recovery_authorities (sentinel TEXT NOT NULL);")
            .expect("injected partial target");
        assert!(run_migrations(&interrupted).is_err());
        let version: i32 = interrupted
            .query_row("SELECT MAX(version) FROM schema_version", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(version, 9);
        assert!(interrupted
            .prepare("SELECT * FROM trust_policy_imports")
            .is_err());

        let interrupted_identity = Connection::open_in_memory().expect("interrupted identity");
        interrupted_identity
            .execute_batch(
                "CREATE TABLE schema_version (version INTEGER NOT NULL);
                 INSERT INTO schema_version VALUES (11);",
            )
            .expect("version eleven");
        for migration in [
            migrate_v1,
            migrate_v2,
            migrate_v3,
            migrate_v4,
            migrate_v5,
            migrate_v6,
            migrate_v7,
            migrate_v8,
            migrate_v9,
            migrate_v10,
            migrate_v11,
        ] {
            migration(&interrupted_identity).expect("legacy migration");
        }
        interrupted_identity
            .execute_batch(
                "CREATE TABLE protected_project_identity_configuration (sentinel TEXT NOT NULL);",
            )
            .expect("injected partial identity target");
        assert!(run_migrations(&interrupted_identity).is_err());
        let version: i32 = interrupted_identity
            .query_row("SELECT MAX(version) FROM schema_version", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(version, 11);
        assert!(interrupted_identity
            .prepare("SELECT locator_digest FROM protected_project_identity_configuration")
            .is_err());
    }
}
