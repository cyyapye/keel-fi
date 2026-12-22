const root = process.argv[2];
const upgrades = process.argv.length === 4 && process.argv[3] === "--upgrades";
if (!root || (!upgrades && process.argv.length !== 3))
  throw new Error("Pass one owned empty D1 seed directory");
const fixtures = process.env.KEEL_TEST_POPULATED_MIGRATION_FIXTURES;
if (upgrades && !fixtures)
  throw new Error("Missing populated upgrade fixtures");
if (!upgrades) {
  const { prepareCostDatabaseSeed } = await import("./test-support/d1-cost");
  await prepareCostDatabaseSeed(root);
}
if (fixtures !== undefined) {
  const { preparePopulatedMigrationFixtureStore } =
    await import("./test-support/populated-migration-fixture-store");
  await preparePopulatedMigrationFixtureStore(fixtures);
}
