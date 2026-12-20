import { migrate, sql } from '../lib/db'

const applied = await migrate()
console.log(applied.length ? `applied: ${applied.join(', ')}` : 'up to date')
await sql.end()
