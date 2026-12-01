import type Database from 'better-sqlite3';

export const AUTOMATIC_FAILED_REQUEST_REASON =
    'Automatically recorded $0 for a failed request with no saved images or reported usage.';

type Candidate = { id: string; user_id: string; usage: string | null };

function hasNoReportedUsage(value: string | null): boolean {
    if (value === null) return true;
    try {
        const parsed = JSON.parse(value) as unknown;
        return (
            !!parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            Object.entries(parsed).every(([key, nested]) => (key === 'usage' || key === 'svgUsage') && nested === null)
        );
    } catch {
        return false;
    }
}

/** The caller supplies the transaction so this can be shared by migration and live request completion. */
export function reconcileFailedRequests(db: Database.Database, id?: string): number {
    const idFilter = id === undefined ? '' : 'g.id=? AND ';
    const candidates = db
        .prepare(
            `SELECT g.id,g.user_id,g.usage FROM generations g
            WHERE ${idFilter}g.active=0 AND g.state='failed' AND g.accounting='needs_reconciliation'
            AND g.cost_units IS NULL AND g.cost_details IS NULL
            AND NOT EXISTS(SELECT 1 FROM images i WHERE i.generation_id=g.id)
            AND NOT EXISTS(SELECT 1 FROM ledger l WHERE l.generation_id=g.id)
            ORDER BY g.created,g.id`
        )
        .all(...(id === undefined ? [] : [id])) as Candidate[];
    const rows = candidates.filter((row) => hasNoReportedUsage(row.usage));
    if (!rows.length) return 0;

    const current = db.prepare('SELECT balance FROM settings WHERE id=1').get() as { balance: number };
    const insert = db.prepare(
        `INSERT INTO ledger(created,kind,amount,actor_id,user_id,generation_id,reason,balance_after)
        VALUES(?,'reconciliation',0,NULL,?,?,?,?)`
    );
    const update = db.prepare("UPDATE generations SET accounting='reconciled',cost_units=0 WHERE id=?");
    const created = Date.now();
    for (const row of rows) {
        insert.run(created, row.user_id, row.id, AUTOMATIC_FAILED_REQUEST_REASON, current.balance);
        update.run(row.id);
    }
    db.prepare('UPDATE settings SET version=version+? WHERE id=1').run(rows.length);
    return rows.length;
}
