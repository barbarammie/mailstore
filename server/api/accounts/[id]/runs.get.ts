import { accountRuns } from '../../../services/accounts'

export default defineEventHandler(event => accountRuns(useDb(), idParam(event)))
