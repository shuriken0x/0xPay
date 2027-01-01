import {
  dropTestDatabase,
  ensureTestDatabase,
  getTestDatabaseName,
  recreateTestDatabase,
} from "../test/helpers/test-database"

const command = process.argv[2] ?? "create"
const database = getTestDatabaseName({ workerId: process.argv[3] })

switch (command) {
  case "create":
    await ensureTestDatabase(database)
    break
  case "recreate":
    await recreateTestDatabase(database)
    break
  case "drop":
    await dropTestDatabase(database)
    break
  default:
    throw new Error(`Unknown test database command "${command}". Use create, recreate, or drop.`)
}

console.log(`${command} test database ${database}`)
