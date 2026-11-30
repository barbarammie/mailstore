import { runMigrations } from '../db/client'
import { closeInterruptedRuns } from '../sync/runner'

// Apply pending migrations before the server handles requests. A failure aborts startup.
export default defineNitroPlugin(() => {
  const db = useDb()
  runMigrations(db)
  closeInterruptedRuns(db)
})
