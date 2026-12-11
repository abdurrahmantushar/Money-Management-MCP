import { after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import {
  createMcpHandler,
  McpServer,
} from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { registerAccountTools } from "../../dist/tools/account.tools.js";
import { registerTransactionTools } from "../../dist/tools/transaction.tools.js";
import { registerCategoryTools } from "../../dist/tools/category.tools.js";
import { registerBudgetTools } from "../../dist/tools/budget.tools.js";
import { registerRecurringTransactionTools } from "../../dist/tools/recurring-transaction.tools.js";
import { registerSavingsGoalTools } from "../../dist/tools/savings-goal.tools.js";
import { __resetSavings, __state } from "./prisma-stub.mjs";

const PROTOCOL_VERSION = "2025-06-18";

const authA = {
  token: "t",
  clientId: "human-a",
  scopes: [],
  extra: { userId: "auth0|savings-a" },
};
const authB = {
  token: "t",
  clientId: "human-b",
  scopes: [],
  extra: { userId: "auth0|savings-b" },
};
const authM2M = {
  token: "t",
  clientId: "m2m",
  scopes: [],
  extra: { userId: "savings-client@clients" },
};

const handler = createMcpHandler(async (ctx) => {
  const server = new McpServer({ name: "savings-test", version: "1.0.0" });
  const auth0Sub =
    typeof ctx.authInfo?.extra?.userId === "string"
      ? ctx.authInfo.extra.userId
      : null;

  server.registerTool(
    "server_status",
    { description: "status", inputSchema: z.object({}) },
    async () => ({ content: [{ type: "text", text: "ok" }] })
  );
  server.registerTool(
    "auth_identity",
    { description: "identity", inputSchema: z.object({}) },
    async () => ({ content: [{ type: "text", text: "ok" }] })
  );

  if (auth0Sub && !auth0Sub.endsWith("@clients")) {
    registerAccountTools(server, auth0Sub);
    registerTransactionTools(server, auth0Sub);
    registerCategoryTools(server, auth0Sub);
    registerBudgetTools(server, auth0Sub);
    registerRecurringTransactionTools(server, auth0Sub);
    registerSavingsGoalTools(server, auth0Sub);
  }

  return server;
});

function parseBody(text) {
  const trimmed = text.trim();
  if (trimmed.startsWith("{")) return JSON.parse(trimmed);
  const line = trimmed
    .split(/\r?\n/)
    .find((entry) => entry.startsWith("data: "));
  return JSON.parse(line.slice("data: ".length));
}

let callId = 100;

async function rpc(body, authInfo = authA) {
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOL_VERSION,
    },
    body: JSON.stringify(body),
  });
  const response = await handler.fetch(request, { authInfo });
  return { status: response.status, parsed: parseBody(await response.text()) };
}

async function callTool(name, args, authInfo = authA) {
  const response = await rpc(
    {
      jsonrpc: "2.0",
      id: ++callId,
      method: "tools/call",
      params: { name, arguments: args },
    },
    authInfo
  );
  const result = response.parsed.result;
  let data = null;
  if (result?.content?.[0]?.text) {
    try {
      data = JSON.parse(result.content[0].text);
    } catch {
      data = null;
    }
  }
  return {
    status: response.status,
    error: response.parsed.error,
    isError: result?.isError === true,
    text: result?.content?.[0]?.text ?? "",
    data,
  };
}

async function toolsList(authInfo) {
  const response = await rpc(
    { jsonrpc: "2.0", id: ++callId, method: "tools/list", params: {} },
    authInfo
  );
  return response.parsed.result.tools.map((tool) => tool.name);
}

function isInputError(result) {
  return (
    Boolean(result.error) ||
    (result.isError === true &&
      /validation|invalid|expected|must be|too large|greater than zero/i.test(
        result.text
      ))
  );
}

async function createGoal(args, authInfo = authA) {
  return callTool(
    "create_savings_goal",
    {
      name: "Goal",
      targetAmount: "100.00",
      ...args,
    },
    authInfo
  );
}

beforeEach(() => __resetSavings());
after(async () => {
  await handler.close();
});

// ---------------------------------------------------------------------------
// Registration and inventory
// ---------------------------------------------------------------------------

test("human tool inventory is 39 and includes all savings tools", async () => {
  const names = await toolsList(authA);
  assert.equal(names.length, 39);

  const savingsTools = [
    "create_savings_goal",
    "list_savings_goals",
    "get_savings_goal",
    "update_savings_goal",
    "delete_savings_goal",
    "add_savings_contribution",
    "withdraw_savings_contribution",
    "list_savings_contributions",
    "get_savings_goal_summary",
  ];
  for (const name of savingsTools) {
    assert.ok(names.includes(name), `missing ${name}`);
  }
});

test("M2M sees exactly two tools and cannot call savings tools", async () => {
  const names = await toolsList(authM2M);
  assert.deepEqual(names.sort(), ["auth_identity", "server_status"]);

  const result = await callTool(
    "create_savings_goal",
    { name: "Nope", targetAmount: "10.00" },
    authM2M
  );
  assert.ok(result.error || result.isError);
});

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

test("create records an opening deposit and computes progress", async () => {
  const result = await createGoal({
    name: "Buy a Laptop",
    targetAmount: "80000.00",
    initialAmount: "20000.00",
  });

  assert.equal(result.isError, false, result.text);
  const goal = result.data.savingsGoal;
  assert.equal(goal.name, "Buy a Laptop");
  assert.equal(goal.currency, "BDT");
  assert.equal(goal.targetAmount, "80000.00");
  assert.equal(goal.currentAmount, "20000.00");
  assert.equal(goal.remainingAmount, "60000.00");
  assert.equal(goal.progressPercentage, "25.00");
  assert.equal(goal.status, "ACTIVE");
  assert.equal(goal.isCompleted, false);
  assert.equal(goal.isOverdue, false);
  assert.equal(goal.targetDate, null);

  const history = await callTool("list_savings_contributions", {
    savingsGoalId: goal.id,
  });
  assert.equal(history.isError, false, history.text);
  assert.equal(history.data.total, 1);
  assert.equal(history.data.contributions[0].amount, "20000.00");
  assert.equal(history.data.contributions[0].type, "DEPOSIT");
  assert.equal(history.data.contributions[0].note, "Initial amount");
});

test("create without initial amount has zero contributions", async () => {
  const result = await createGoal({ name: "Phone", targetAmount: "500.00" });
  assert.equal(result.isError, false, result.text);
  const goal = result.data.savingsGoal;
  assert.equal(goal.currentAmount, "0.00");
  assert.equal(goal.remainingAmount, "500.00");
  assert.equal(goal.progressPercentage, "0.00");

  const history = await callTool("list_savings_contributions", {
    savingsGoalId: goal.id,
  });
  assert.equal(history.data.total, 0);
});

test("create immediately completed when initial equals target", async () => {
  const result = await createGoal({
    targetAmount: "100.00",
    initialAmount: "100.00",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.status, "COMPLETED");
  assert.equal(result.data.savingsGoal.progressPercentage, "100.00");
});

test("create rejects initial amount above target", async () => {
  const result = await createGoal({
    targetAmount: "100.00",
    initialAmount: "100.01",
  });
  assert.ok(result.isError);
  assert.match(result.text, /Initial amount cannot exceed/i);
});

test("create normalizes currency to uppercase", async () => {
  const result = await createGoal({
    targetAmount: "10.00",
    currency: "usd",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.currency, "USD");
});

test("create rejects invalid money values", async () => {
  for (const value of ["0", "-5", "1.001", "abc", ""]) {
    const result = await createGoal({ targetAmount: value });
    assert.ok(isInputError(result), `expected invalid for ${value}`);
  }

  const numeric = await createGoal({ targetAmount: 100 });
  assert.ok(isInputError(numeric), "numeric amount must be rejected");
});

test("create rejects invalid currency codes", async () => {
  for (const currency of ["BD", "US1", "US"]) {
    const result = await createGoal({
      targetAmount: "10.00",
      currency,
    });
    assert.ok(isInputError(result), `expected invalid for ${currency}`);
  }
});

test("create accepts a future target date and exposes it", async () => {
  const deadline = "2030-01-01T00:00:00.000Z";
  const result = await createGoal({
    targetAmount: "10.00",
    deadline,
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.targetDate, deadline);
});

// ---------------------------------------------------------------------------
// List / Get
// ---------------------------------------------------------------------------

test("list is scoped to the authenticated user", async () => {
  await createGoal({ name: "A Goal", targetAmount: "10.00" });
  await createGoal(
    { name: "B Goal", targetAmount: "20.00" },
    authB
  );

  const listA = await callTool("list_savings_goals", {});
  assert.equal(listA.isError, false, listA.text);
  assert.equal(listA.data.total, 1);
  assert.equal(listA.data.savingsGoals[0].name, "A Goal");

  const listB = await callTool("list_savings_goals", {}, authB);
  assert.equal(listB.data.total, 1);
  assert.equal(listB.data.savingsGoals[0].name, "B Goal");
});

test("list filters active, completed and overdue goals", async () => {
  await createGoal({ targetAmount: "100.00", initialAmount: "10.00" });
  await createGoal({
    targetAmount: "100.00",
    initialAmount: "100.00",
  });
  await createGoal({
    targetAmount: "100.00",
    deadline: "2020-01-01T00:00:00.000Z",
  });

  const active = await callTool("list_savings_goals", { status: "ACTIVE" });
  assert.equal(active.data.total, 1);
  assert.equal(active.data.savingsGoals[0].status, "ACTIVE");

  const completed = await callTool("list_savings_goals", {
    status: "COMPLETED",
  });
  assert.equal(completed.data.total, 1);
  assert.equal(completed.data.savingsGoals[0].status, "COMPLETED");

  const overdue = await callTool("list_savings_goals", {
    status: "OVERDUE",
  });
  assert.equal(overdue.data.total, 1);
  assert.equal(overdue.data.savingsGoals[0].status, "OVERDUE");
});

test("list honors limit", async () => {
  await createGoal({ name: "One" });
  await createGoal({ name: "Two" });
  await createGoal({ name: "Three" });

  const result = await callTool("list_savings_goals", { limit: 2 });
  assert.equal(result.data.total, 2);
});

test("get returns own goal and hides other users' goals", async () => {
  const created = await createGoal({ name: "Private" });
  const id = created.data.savingsGoal.id;

  const own = await callTool("get_savings_goal", { savingsGoalId: id });
  assert.equal(own.isError, false, own.text);
  assert.equal(own.data.savingsGoal.id, id);

  const other = await callTool(
    "get_savings_goal",
    { savingsGoalId: id },
    authB
  );
  assert.ok(other.isError);
  assert.equal(other.text, "Savings goal not found.");
});

// ---------------------------------------------------------------------------
// Update
// ---------------------------------------------------------------------------

test("update changes name, description, target and target date", async () => {
  const created = await createGoal({
    targetAmount: "100.00",
    initialAmount: "20.00",
  });
  const id = created.data.savingsGoal.id;
  const deadline = "2031-05-05T00:00:00.000Z";

  const result = await callTool("update_savings_goal", {
    savingsGoalId: id,
    name: "Renamed",
    description: "New description",
    targetAmount: "200.00",
    deadline,
  });
  assert.equal(result.isError, false, result.text);
  const goal = result.data.savingsGoal;
  assert.equal(goal.name, "Renamed");
  assert.equal(goal.description, "New description");
  assert.equal(goal.targetAmount, "200.00");
  assert.equal(goal.targetDate, deadline);
  assert.equal(goal.remainingAmount, "180.00");
});

test("update rejects an empty patch", async () => {
  const created = await createGoal({});
  const result = await callTool("update_savings_goal", {
    savingsGoalId: created.data.savingsGoal.id,
  });
  assert.ok(result.isError);
  assert.match(result.text, /At least one field/i);
});

test("update rejects a target below the current saved amount", async () => {
  const created = await createGoal({
    targetAmount: "100.00",
    initialAmount: "60.00",
  });
  const result = await callTool("update_savings_goal", {
    savingsGoalId: created.data.savingsGoal.id,
    targetAmount: "50.00",
  });
  assert.ok(result.isError);
  assert.match(result.text, /cannot be lower than the current saved amount/i);
});

test("update can clear description and target date with null", async () => {
  const created = await createGoal({
    description: "Initial",
    targetAmount: "10.00",
    deadline: "2030-01-01T00:00:00.000Z",
  });
  const result = await callTool("update_savings_goal", {
    savingsGoalId: created.data.savingsGoal.id,
    description: null,
    deadline: null,
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.description, null);
  assert.equal(result.data.savingsGoal.targetDate, null);
});

test("update reopens a completed goal when target increases", async () => {
  const created = await createGoal({
    targetAmount: "100.00",
    initialAmount: "100.00",
  });
  assert.equal(created.data.savingsGoal.status, "COMPLETED");

  const result = await callTool("update_savings_goal", {
    savingsGoalId: created.data.savingsGoal.id,
    targetAmount: "200.00",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.status, "ACTIVE");
});

test("currency is immutable after creation", async () => {
  const created = await createGoal({
    targetAmount: "10.00",
    currency: "USD",
  });
  const id = created.data.savingsGoal.id;

  await callTool("update_savings_goal", {
    savingsGoalId: id,
    name: "Still USD",
    currency: "BDT",
  });

  const goal = await callTool("get_savings_goal", { savingsGoalId: id });
  assert.equal(goal.data.savingsGoal.currency, "USD");
});

test("update hides other users' goals", async () => {
  const created = await createGoal({});
  const result = await callTool(
    "update_savings_goal",
    { savingsGoalId: created.data.savingsGoal.id, name: "Hijack" },
    authB
  );
  assert.ok(result.isError);
  assert.equal(result.text, "Savings goal not found.");
});

// ---------------------------------------------------------------------------
// Delete
// ---------------------------------------------------------------------------

test("delete requires explicit confirmation", async () => {
  const created = await createGoal({});
  const result = await callTool("delete_savings_goal", {
    savingsGoalId: created.data.savingsGoal.id,
    confirm: false,
  });
  assert.ok(result.isError);
  assert.match(result.text, /explicit confirmation/i);
});

test("delete hides other users' goals", async () => {
  const created = await createGoal({});
  const result = await callTool(
    "delete_savings_goal",
    { savingsGoalId: created.data.savingsGoal.id, confirm: true },
    authB
  );
  assert.ok(result.isError);
  assert.equal(result.text, "Savings goal not found.");
});

test("delete removes goal and cascades contribution history", async () => {
  const created = await createGoal({
    targetAmount: "100.00",
    initialAmount: "25.00",
  });
  const id = created.data.savingsGoal.id;

  const deleted = await callTool("delete_savings_goal", {
    savingsGoalId: id,
    confirm: true,
  });
  assert.equal(deleted.isError, false, deleted.text);

  const get = await callTool("get_savings_goal", { savingsGoalId: id });
  assert.ok(get.isError);

  const history = await callTool("list_savings_contributions", {
    savingsGoalId: id,
  });
  assert.ok(history.isError);
  assert.equal(history.text, "Savings goal not found.");
});

// ---------------------------------------------------------------------------
// Contributions
// ---------------------------------------------------------------------------

test("add contribution updates progress and keeps ledger history", async () => {
  const created = await createGoal({ targetAmount: "1000.00" });
  const id = created.data.savingsGoal.id;

  const result = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "250.50",
    note: "Bonus",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.currentAmount, "250.50");
  assert.equal(result.data.savingsGoal.remainingAmount, "749.50");
  assert.equal(result.data.savingsGoal.progressPercentage, "25.05");
  assert.equal(result.data.contribution.amount, "250.50");
  assert.equal(result.data.contribution.type, "DEPOSIT");

  const history = await callTool("list_savings_contributions", {
    savingsGoalId: id,
  });
  assert.equal(history.data.total, 1);
});

test("add contribution rejects overfunding and completed goals", async () => {
  const created = await createGoal({ targetAmount: "100.00" });
  const id = created.data.savingsGoal.id;

  const tooMuch = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "100.01",
  });
  assert.ok(tooMuch.isError);
  assert.match(tooMuch.text, /exceeds the remaining target/i);

  const exact = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "100.00",
  });
  assert.equal(exact.isError, false, exact.text);
  assert.equal(exact.data.savingsGoal.status, "COMPLETED");

  const afterComplete = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "1.00",
  });
  assert.ok(afterComplete.isError);
});

test("add contribution rejects invalid amounts", async () => {
  const created = await createGoal({ targetAmount: "100.00" });
  const id = created.data.savingsGoal.id;

  for (const amount of ["0", "-1", "1.001", "abc"]) {
    const result = await callTool("add_savings_contribution", {
      savingsGoalId: id,
      amount,
    });
    assert.ok(isInputError(result), `expected invalid for ${amount}`);
  }
});

test("add contribution hides other users' goals", async () => {
  const created = await createGoal({});
  const result = await callTool(
    "add_savings_contribution",
    { savingsGoalId: created.data.savingsGoal.id, amount: "5.00" },
    authB
  );
  assert.ok(result.isError);
  assert.equal(result.text, "Savings goal not found.");
});

test("contribution idempotency key prevents double posting", async () => {
  const created = await createGoal({ targetAmount: "100.00" });
  const id = created.data.savingsGoal.id;

  const first = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "10.00",
    idempotencyKey: "key-1",
  });
  assert.equal(first.isError, false, first.text);

  const second = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "10.00",
    idempotencyKey: "key-1",
  });
  assert.equal(second.isError, false, second.text);
  assert.equal(
    second.data.contribution.id,
    first.data.contribution.id
  );
  assert.equal(second.data.savingsGoal.currentAmount, "10.00");

  const conflicting = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "20.00",
    idempotencyKey: "key-1",
  });
  assert.ok(conflicting.isError);
  assert.match(conflicting.text, /different amount/i);
});

test("concurrent contributions cannot overfund a goal", async () => {
  const created = await createGoal({ targetAmount: "100.00" });
  const id = created.data.savingsGoal.id;

  const [first, second] = await Promise.all([
    callTool("add_savings_contribution", {
      savingsGoalId: id,
      amount: "60.00",
    }),
    callTool("add_savings_contribution", {
      savingsGoalId: id,
      amount: "60.00",
    }),
  ]);

  const successes = [first, second].filter((result) => !result.isError);
  assert.equal(successes.length, 1);

  const goal = await callTool("get_savings_goal", { savingsGoalId: id });
  assert.equal(goal.data.savingsGoal.currentAmount, "60.00");
});

// ---------------------------------------------------------------------------
// Withdrawals
// ---------------------------------------------------------------------------

test("withdraw reduces the saved amount safely", async () => {
  const created = await createGoal({
    targetAmount: "1000.00",
    initialAmount: "500.00",
  });
  const id = created.data.savingsGoal.id;

  const result = await callTool("withdraw_savings_contribution", {
    savingsGoalId: id,
    amount: "200.00",
    note: "Emergency",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.currentAmount, "300.00");
  assert.equal(result.data.savingsGoal.remainingAmount, "700.00");
  assert.equal(result.data.savingsGoal.progressPercentage, "30.00");
  assert.equal(result.data.contribution.type, "WITHDRAWAL");
});

test("withdraw never allows the saved amount to go negative", async () => {
  const created = await createGoal({
    targetAmount: "100.00",
    initialAmount: "10.00",
  });
  const id = created.data.savingsGoal.id;

  const result = await callTool("withdraw_savings_contribution", {
    savingsGoalId: id,
    amount: "10.01",
  });
  assert.ok(result.isError);
  assert.match(result.text, /exceeds the current saved amount/i);

  const goal = await callTool("get_savings_goal", { savingsGoalId: id });
  assert.equal(goal.data.savingsGoal.currentAmount, "10.00");
});

test("targeted withdrawal reverses a specific contribution", async () => {
  const created = await createGoal({ targetAmount: "1000.00" });
  const id = created.data.savingsGoal.id;

  const deposit = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "100.00",
  });
  await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "50.00",
  });
  const depositId = deposit.data.contribution.id;

  const withdrawal = await callTool("withdraw_savings_contribution", {
    savingsGoalId: id,
    amount: "100.00",
    contributionId: depositId,
  });
  assert.equal(withdrawal.isError, false, withdrawal.text);
  assert.equal(
    withdrawal.data.contribution.reversesContributionId,
    depositId
  );
  assert.equal(withdrawal.data.savingsGoal.currentAmount, "50.00");

  const overReverse = await callTool("withdraw_savings_contribution", {
    savingsGoalId: id,
    amount: "1.00",
    contributionId: depositId,
  });
  assert.ok(overReverse.isError);
  assert.match(overReverse.text, /reversible amount/i);
});

test("withdrawal reopens a completed goal", async () => {
  const created = await createGoal({
    targetAmount: "100.00",
    initialAmount: "100.00",
  });
  assert.equal(created.data.savingsGoal.status, "COMPLETED");

  const result = await callTool("withdraw_savings_contribution", {
    savingsGoalId: created.data.savingsGoal.id,
    amount: "10.00",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.status, "ACTIVE");
});

test("withdrawal hides other users' goals and contributions", async () => {
  const created = await createGoal({
    targetAmount: "100.00",
    initialAmount: "10.00",
  });
  const id = created.data.savingsGoal.id;

  const otherGoal = await callTool(
    "withdraw_savings_contribution",
    { savingsGoalId: id, amount: "1.00" },
    authB
  );
  assert.ok(otherGoal.isError);
  assert.equal(otherGoal.text, "Savings goal not found.");

  const history = await callTool("list_savings_contributions", {
    savingsGoalId: id,
  });
  const depositId = history.data.contributions[0].id;

  const otherContribution = await callTool(
    "withdraw_savings_contribution",
    { savingsGoalId: id, amount: "1.00", contributionId: depositId },
    authB
  );
  assert.ok(otherContribution.isError);
});

// ---------------------------------------------------------------------------
// Decimal precision
// ---------------------------------------------------------------------------

test("decimal precision is exact and serialized to two decimals", async () => {
  const created = await createGoal({
    targetAmount: "0.30",
    initialAmount: "0.10",
  });
  const id = created.data.savingsGoal.id;

  const result = await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "0.20",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.currentAmount, "0.30");
  assert.equal(result.data.savingsGoal.remainingAmount, "0.00");
  assert.equal(result.data.savingsGoal.progressPercentage, "100.00");
  assert.equal(result.data.savingsGoal.status, "COMPLETED");
});

test("large decimal values stay within DECIMAL(15,2)", async () => {
  const result = await createGoal({
    targetAmount: "9999999999999.99",
    initialAmount: "0.01",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.savingsGoal.targetAmount, "9999999999999.99");
  assert.equal(result.data.savingsGoal.currentAmount, "0.01");
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

test("summary groups totals by currency and classifies goals", async () => {
  await createGoal({
    targetAmount: "80000.00",
    initialAmount: "20000.00",
    deadline: "2030-01-01T00:00:00.000Z",
  });
  await createGoal({
    targetAmount: "5000.00",
    initialAmount: "5000.00",
  });
  await createGoal({
    targetAmount: "1000.00",
    deadline: "2020-01-01T00:00:00.000Z",
  });
  await createGoal({
    targetAmount: "100.00",
    currency: "USD",
  });

  const result = await callTool("get_savings_goal_summary", {});
  assert.equal(result.isError, false, result.text);

  assert.deepEqual(result.data.counts, {
    total: 4,
    active: 2,
    completed: 1,
    overdue: 1,
    cancelled: 0,
  });

  const bdt = result.data.totals.find((entry) => entry.currency === "BDT");
  const usd = result.data.totals.find((entry) => entry.currency === "USD");
  assert.ok(bdt);
  assert.ok(usd);
  assert.equal(bdt.totalTarget, "86000.00");
  assert.equal(bdt.totalSaved, "25000.00");
  assert.equal(bdt.totalRemaining, "61000.00");
  assert.equal(bdt.overallProgress, "29.07");
  assert.equal(usd.totalTarget, "100.00");
  assert.equal(usd.totalSaved, "0.00");
  assert.equal(usd.totalRemaining, "100.00");
  assert.equal(usd.overallProgress, "0.00");
});

test("summary can be filtered to one currency", async () => {
  await createGoal({ targetAmount: "100.00", currency: "BDT" });
  await createGoal({ targetAmount: "50.00", currency: "USD" });

  const result = await callTool("get_savings_goal_summary", {
    currency: "usd",
  });
  assert.equal(result.isError, false, result.text);
  assert.equal(result.data.totals.length, 1);
  assert.equal(result.data.totals[0].currency, "USD");
  assert.equal(result.data.counts.total, 1);
});

test("summary marks goals overdue using the target date", async () => {
  await createGoal({
    targetAmount: "100.00",
    initialAmount: "10.00",
    deadline: "2020-01-01T00:00:00.000Z",
  });

  const result = await callTool("get_savings_goal_summary", {});
  assert.equal(result.data.counts.overdue, 1);
  assert.equal(result.data.counts.active, 0);
});

// ---------------------------------------------------------------------------
// Side-effect guarantees
// ---------------------------------------------------------------------------

test("savings tools never create, update or delete transactions", async () => {
  const created = await createGoal({
    targetAmount: "100.00",
    initialAmount: "10.00",
  });
  const id = created.data.savingsGoal.id;

  await callTool("add_savings_contribution", {
    savingsGoalId: id,
    amount: "10.00",
  });
  await callTool("withdraw_savings_contribution", {
    savingsGoalId: id,
    amount: "5.00",
  });
  await callTool("update_savings_goal", {
    savingsGoalId: id,
    name: "Renamed",
  });
  await callTool("get_savings_goal_summary", {});
  await callTool("delete_savings_goal", {
    savingsGoalId: id,
    confirm: true,
  });

  assert.equal(__state.transactionMutations, 0);
});
