# MySQL backup and recovery procedure

This procedure is for the existing CampusConnect MySQL 8 database. A backup contains student and staff personal information, attendance, marks, and authentication hashes; treat every dump as confidential college data. No backup or restore is run as part of application development.

## Prepare credentials and storage

1. Ask the database administrator for a dedicated backup account with the minimum required read/lock privileges and the privileges needed to include routines, events, and triggers if the college uses them.
2. Put client credentials in a MySQL option file outside the repository, for example `C:\ProgramData\CampusConnect\mysql-backup.cnf`:

   ```ini
   [client]
   user=campusconnect_backup
   password=REPLACE_WITH_SECRET
   host=127.0.0.1
   port=3306
   ```

   Restrict the file ACL to the backup service account and database administrators. Do not put the password in a command argument, source file, chat, or log.
3. Choose a dedicated encrypted volume or approved encrypted backup destination. Restrict its ACL to the backup service and recovery administrators. Set a retention period approved by the college and securely remove expired copies under its data-retention policy.
4. Create a new timestamped output file. Never point a backup command at an existing dump.

## Create a consistent dump

Run from PowerShell after substituting the approved database name and a new output path. `--defaults-extra-file` must be the first MySQL option:

```powershell
$dumpPath = 'E:\CampusConnectBackups\campusconnect-YYYYMMDD-HHMMSS.sql'
mysqldump.exe --defaults-extra-file='C:\ProgramData\CampusConnect\mysql-backup.cnf' --single-transaction --routines --events --triggers --hex-blob --set-gtid-purged=OFF --databases campusconnect --result-file=$dumpPath
if ($LASTEXITCODE -ne 0) { throw 'mysqldump failed; retain the existing database and investigate.' }
```

Use `--single-transaction` for InnoDB tables; if the database contains nontransactional tables, coordinate a maintenance window and an appropriate locking strategy with the DBA. Record the dump's creation time, source server, and schema revision in a separate restricted operations record. Generate a checksum and keep it with the backup:

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath $dumpPath
```

The checksum detects accidental corruption; it does not encrypt or authenticate the dump. Keep the checksum record with restricted access too.

## Verify the backup

At minimum, check that `mysqldump` returned exit code 0, the newly created file is nonempty, and the checksum can be read. Periodically verify recoverability by restoring a copy into a separate, isolated test MySQL instance or a newly created database such as `campusconnect_restore_test` with no application pointed at it. Use a separate test credential and verify expected tables, row counts, Alembic revision, and representative record integrity with the DBA. Do not test restore against `campusconnect`, a production alias, or a database used by the application. Remove the isolated test database only after a DBA confirms its exact name and that no application uses it.

For a local test server, create a new empty test database first using a DBA-reviewed command, then import the dump into that database. Because the dump created with `--databases` includes `CREATE DATABASE campusconnect`, do not import it directly if that name resolves to the live database. For safer test verification, create a separate dump without `--databases`, or have the DBA review and transform the dump's database selection before import. Never edit or restore over the only backup copy.

## Recovery

1. Declare the incident and identify the authoritative backup and target environment with the college DBA. Preserve the current database and relevant logs; do not drop or clear anything during diagnosis.
2. Confirm the backup checksum, backup timestamp, target MySQL version, encryption/key availability, and tested restore procedure.
3. Restore first to an isolated recovery database or server. Validate schema, Alembic revision, row counts, account access controls, and application behavior with the DBA and data owner.
4. Plan any production cutover with the college's incident/change process. Stop application writes during the approved cutover, preserve a separate pre-recovery snapshot, and use a DBA-reviewed target-specific import. Reconcile records written after the selected backup before reopening the application.
5. Verify application connectivity and read/write health, then record the recovery point, recovery time, validation, and follow-up actions. Retain the pre-recovery copy under the incident retention policy.

This document does not authorize a production restore, overwrite, deletion, or deployment. A restore has not been performed or validated against a separate database in this project workspace.
