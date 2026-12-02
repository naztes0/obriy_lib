const connectionString = process.env.TEST_DATABASE_URL;
if (!connectionString || new URL(connectionString).pathname !== '/obriy_lib_test') {
  throw new Error('TEST_DATABASE_URL must point to obriy_lib_test');
}
process.env.DATABASE_URL = connectionString;
await import('./migrate.js');
