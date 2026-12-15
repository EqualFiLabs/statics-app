import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { getTableConfig } from "drizzle-orm/pg-core";
import { getAddress } from "viem";
import * as schema from "../ponder.schema";
import { encodeCursor } from "../src/api/pagination";

const { select } = vi.hoisted(() => ({ select: vi.fn() }));
vi.mock("ponder:api", () => ({ db: { select } }));
vi.mock("ponder:schema", () => schema);

const client = new PGlite();
const database = drizzle(client);
const borrower = "0x1a3cb6a8e62ff03c42aa200cdb0d560fe033f67a";
const other = "0x0000000000000000000000000000000000000001";
vi.stubEnv("PONDER_DEPLOYMENT_ID", "selected");
const { default: app } = await import("../src/api");

beforeAll(async () => {
  const config = getTableConfig(schema.activeLoan);
  await client.exec(
    `CREATE TABLE "${config.name}" (${config.columns.map((c) => `"${c.name}" ${c.getSQLType()}`).join(",")})`
  );
  select.mockImplementation((fields) => database.select(fields));
  await database.insert(schema.activeLoan).values(
    (
      [
        [9n, "selected", borrower, 99n],
        [10n, "selected", other, 99n],
        [11n, "selected", borrower, 100n],
        [12n, "other", borrower, 99n],
      ] as const
    ).map(([id, deploymentId, owner, recoverableAt]) => ({
      key: `${deploymentId}:${id}`,
      id,
      deploymentId,
      borrower: getAddress(owner),
      recoverableAt,
      basketId: 7n,
      maturity: 50n,
      updatedAtBlock: 200n,
    }))
  );
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await client.close();
});

describe("wallet and recoverable loan IDs", () => {
  it("paginates the active borrower loans for the configured deployment", async () => {
    const path = `/wallets/${borrower}/loans?limit=1`;
    const first = await (await app.request(path)).json();
    expect(first).toEqual({
      deploymentId: "selected",
      items: [{ id: "9" }],
      nextCursor: encodeCursor(9n),
    });
    const second = await (await app.request(`${path}&cursor=${first.nextCursor}`)).json();
    expect(second).toEqual({
      deploymentId: "selected",
      items: [{ id: "11" }],
      nextCursor: null,
    });
    expect((await app.request(`${path}&cursor=`)).status).toBe(400);
  });

  it("retains public recovery pagination and strictly excludes the grace boundary", async () => {
    const path = "/loans/recoverable?asOf=100&limit=1";
    const first = await (await app.request(path)).json();
    expect(first).toEqual({
      deploymentId: "selected",
      items: [{ id: "9" }],
      nextCursor: encodeCursor(9n),
    });
    const second = await (await app.request(`${path}&cursor=${first.nextCursor}`)).json();
    expect(second).toEqual({
      deploymentId: "selected",
      items: [{ id: "10" }],
      nextCursor: null,
    });
  });
});
