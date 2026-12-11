import { Prisma } from "../../dist/generated/prisma/client.js";

const state = {
  users: [
    {
      id: "user_a",
      name: "Savings User A",
      email: "savings-a@example.test",
      auth0Sub: "auth0|savings-a",
    },
    {
      id: "user_b",
      name: "Savings User B",
      email: "savings-b@example.test",
      auth0Sub: "auth0|savings-b",
    },
  ],
  savingsGoals: [],
  savingsContributions: [],
  transactionMutations: 0,
};

let goalSeq = 0;
let contributionSeq = 0;
let txChain = Promise.resolve();

const MONEY_FIELDS = new Set([
  "amount",
  "targetAmount",
  "currentAmount",
]);

function toDecimal(value) {
  if (value instanceof Prisma.Decimal) return value;
  return new Prisma.Decimal(String(value));
}

function pick(row, select) {
  if (!row) return null;
  if (!select) return { ...row };
  const out = {};
  for (const key of Object.keys(select)) out[key] = row[key];
  return out;
}

function eq(a, b) {
  if (a instanceof Prisma.Decimal || b instanceof Prisma.Decimal) {
    return toDecimal(a).equals(toDecimal(b));
  }
  if (a instanceof Date || b instanceof Date) {
    return (
      a instanceof Date && b instanceof Date && a.getTime() === b.getTime()
    );
  }
  return a === b;
}

function compare(value, target, op) {
  if (value === null || value === undefined) return false;
  let left;
  let right;
  if (value instanceof Date || target instanceof Date) {
    left = value.getTime();
    right = target.getTime();
  } else {
    left = toDecimal(value);
    right = toDecimal(target);
  }
  switch (op) {
    case "gte":
      return left >= right;
    case "gt":
      return left > right;
    case "lte":
      return left <= right;
    case "lt":
      return left < right;
    default:
      return false;
  }
}

function matchValue(value, cond) {
  if (cond === null) return value === null || value === undefined;
  if (cond instanceof Prisma.Decimal || cond instanceof Date) {
    return eq(value, cond);
  }
  if (cond && typeof cond === "object") {
    if (Array.isArray(cond)) return cond.some((entry) => eq(value, entry));
    if ("in" in cond) return cond.in.some((entry) => eq(value, entry));
    if ("equals" in cond) return eq(value, cond.equals);
    let ok = true;
    if ("gte" in cond) ok = ok && compare(value, cond.gte, "gte");
    if ("gt" in cond) ok = ok && compare(value, cond.gt, "gt");
    if ("lte" in cond) ok = ok && compare(value, cond.lte, "lte");
    if ("lt" in cond) ok = ok && compare(value, cond.lt, "lt");
    if ("not" in cond) ok = ok && !matchValue(value, cond.not);
    return ok;
  }
  return eq(value, cond);
}

function matches(row, where) {
  if (!where) return true;
  for (const [key, cond] of Object.entries(where)) {
    if (key === "OR") {
      if (!cond.some((entry) => matches(row, entry))) return false;
      continue;
    }
    if (key === "AND") {
      if (!cond.every((entry) => matches(row, entry))) return false;
      continue;
    }
    if (key === "NOT") {
      if (matches(row, cond)) return false;
      continue;
    }
    if (!matchValue(row[key], cond)) return false;
  }
  return true;
}

function sortRows(rows, orderBy) {
  if (!orderBy) return [...rows];
  const entries = Array.isArray(orderBy) ? orderBy : [orderBy];
  return [...rows].sort((a, b) => {
    for (const entry of entries) {
      for (const [key, direction] of Object.entries(entry)) {
        const left = a[key];
        const right = b[key];
        let result = 0;
        if (left instanceof Date && right instanceof Date) {
          result = left.getTime() - right.getTime();
        } else if (
          left instanceof Prisma.Decimal ||
          right instanceof Prisma.Decimal
        ) {
          result = toDecimal(left).cmp(toDecimal(right));
        } else if (left < right) {
          result = -1;
        } else if (left > right) {
          result = 1;
        }
        if (result !== 0) {
          return direction === "desc" ? -result : result;
        }
      }
    }
    return 0;
  });
}

function applyData(row, data) {
  for (const [key, value] of Object.entries(data)) {
    row[key] = MONEY_FIELDS.has(key) ? toDecimal(value) : value;
  }
}

function savingsGoalModel() {
  return {
    async findFirst({ where, orderBy } = {}) {
      const rows = sortRows(
        state.savingsGoals.filter((row) => matches(row, where)),
        orderBy
      );
      return rows[0] ? { ...rows[0] } : null;
    },
    async findMany({ where, orderBy, take } = {}) {
      let rows = sortRows(
        state.savingsGoals.filter((row) => matches(row, where)),
        orderBy
      );
      if (typeof take === "number") rows = rows.slice(0, take);
      return rows.map((row) => ({ ...row }));
    },
    async create({ data } = {}) {
      const now = new Date();
      const row = {
        id: data.id ?? `sg_${++goalSeq}`,
        name: data.name,
        description: data.description ?? null,
        targetAmount: toDecimal(data.targetAmount),
        currentAmount: toDecimal(data.currentAmount ?? "0.00"),
        currency: data.currency ?? "BDT",
        deadline: data.deadline ?? null,
        status: data.status ?? "ACTIVE",
        createdAt: now,
        updatedAt: now,
        userId: data.userId,
      };
      state.savingsGoals.push(row);
      return { ...row };
    },
    async updateMany({ where, data } = {}) {
      const rows = state.savingsGoals.filter((row) => matches(row, where));
      for (const row of rows) {
        applyData(row, data);
        row.updatedAt = new Date();
      }
      return { count: rows.length };
    },
    async deleteMany({ where } = {}) {
      const removed = [];
      for (let index = state.savingsGoals.length - 1; index >= 0; index -= 1) {
        if (matches(state.savingsGoals[index], where)) {
          removed.push(state.savingsGoals.splice(index, 1)[0]);
        }
      }
      const removedIds = new Set(removed.map((row) => row.id));
      state.savingsContributions = state.savingsContributions.filter(
        (row) => !removedIds.has(row.goalId)
      );
      return { count: removed.length };
    },
  };
}

function savingsContributionModel() {
  return {
    async findFirst({ where, orderBy } = {}) {
      const rows = sortRows(
        state.savingsContributions.filter((row) => matches(row, where)),
        orderBy
      );
      return rows[0] ? { ...rows[0] } : null;
    },
    async findMany({ where, orderBy, take } = {}) {
      let rows = sortRows(
        state.savingsContributions.filter((row) => matches(row, where)),
        orderBy
      );
      if (typeof take === "number") rows = rows.slice(0, take);
      return rows.map((row) => ({ ...row }));
    },
    async create({ data } = {}) {
      const now = new Date();
      const row = {
        id: data.id ?? `sc_${++contributionSeq}`,
        amount: toDecimal(data.amount),
        type: data.type,
        note: data.note ?? null,
        occurredAt: data.occurredAt ?? now,
        createdAt: now,
        userId: data.userId,
        goalId: data.goalId,
        reversesContributionId: data.reversesContributionId ?? null,
        idempotencyKey: data.idempotencyKey ?? null,
      };
      state.savingsContributions.push(row);
      return { ...row };
    },
    async deleteMany({ where } = {}) {
      const removed = [];
      for (let index = state.savingsContributions.length - 1; index >= 0; index -= 1) {
        if (matches(state.savingsContributions[index], where)) {
          removed.push(state.savingsContributions.splice(index, 1)[0]);
        }
      }
      return { count: removed.length };
    },
  };
}

const userModel = {
  async findUnique({ where, select } = {}) {
    const row = state.users.find((user) =>
      Object.entries(where).every(([key, value]) => user[key] === value)
    );
    if (!row) return null;
    return select ? pick(row, select) : { ...row };
  },
  async upsert({ where, create } = {}) {
    const existing = state.users.find((user) =>
      Object.entries(where).every(([key, value]) => user[key] === value)
    );
    if (existing) return { ...existing };
    const row = { id: `user_${state.users.length + 1}`, ...create };
    state.users.push(row);
    return { ...row };
  },
};

function emptyModel() {
  return {
    async findFirst() {
      return null;
    },
    async findUnique() {
      return null;
    },
    async findMany() {
      return [];
    },
    async aggregate() {
      return { _sum: { amount: null }, _count: { _all: 0 } };
    },
  };
}

const transactionModel = {
  async create() {
    state.transactionMutations += 1;
    throw new Error("Unexpected transaction.create call");
  },
  async update() {
    state.transactionMutations += 1;
    throw new Error("Unexpected transaction.update call");
  },
  async delete() {
    state.transactionMutations += 1;
    throw new Error("Unexpected transaction.delete call");
  },
  async findMany() {
    return [];
  },
  async aggregate() {
    return { _sum: { amount: null }, _count: { _all: 0 } };
  },
};

const prisma = {
  user: userModel,
  savingsGoal: savingsGoalModel(),
  savingsContribution: savingsContributionModel(),
  account: emptyModel(),
  category: emptyModel(),
  transaction: transactionModel,
  async $transaction(arg) {
    if (typeof arg === "function") {
      const run = txChain.then(() => arg(prisma));
      txChain = run.then(
        () => undefined,
        () => undefined
      );
      return run;
    }
    return Promise.all(arg);
  },
  async $connect() {},
  async $disconnect() {},
};

export { prisma };
export const __state = state;

export function __resetSavings() {
  state.savingsGoals.length = 0;
  state.savingsContributions.length = 0;
  state.transactionMutations = 0;
  goalSeq = 0;
  contributionSeq = 0;
  txChain = Promise.resolve();
}
