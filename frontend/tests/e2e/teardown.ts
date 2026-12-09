import { dropDatabase } from "./database.ts";

export default async function teardown(): Promise<void> {
  await dropDatabase();
}
