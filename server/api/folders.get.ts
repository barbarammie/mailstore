import { folderTree } from '../services/query'

export default defineEventHandler(() => folderTree(useDb()))
