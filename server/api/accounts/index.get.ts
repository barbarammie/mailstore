import { listAccounts } from '../../services/accounts'
import { isRunning } from '../../sync/runner'

export default defineEventHandler(() => listAccounts(useDb(), isRunning))
