import * as z from "zod/v4";
import { prisma } from "../database/prisma.js";
import { getAuthenticatedUser } from "../services/user.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { formatMoney, isValidMoneyString, sumMoney, toMoney, } from "../utils/money.js";
const idSchema = z.string().min(1);
const nameSchema = z.string().trim().min(1).max(100);
const descriptionSchema = z.string().max(500);
const deadlineSchema = z.string().datetime();
const moneySchema = z
    .string()
    .refine(isValidMoneyString, "Amount must be a positive decimal string with at most two decimal places.");
const currencySchema = z
    .string()
    .regex(/^[A-Za-z]{3}$/, "Currency must be a three-letter code.")
    .transform((value) => value.toUpperCase());
const filterStatusSchema = z.enum([
    "ACTIVE",
    "COMPLETED",
    "CANCELLED",
    "OVERDUE",
]);
const contributionTypeSchema = z.enum(["DEPOSIT", "WITHDRAWAL"]);
const idempotencyKeySchema = z.string().trim().min(1).max(191);
class SavingsError extends Error {
}
function isOverdue(goal, now) {
    return (goal.status === "ACTIVE" &&
        goal.deadline !== null &&
        goal.deadline.getTime() < now.getTime() &&
        new Prisma.Decimal(goal.currentAmount).lt(goal.targetAmount));
}
function displayStatus(goal, now) {
    if (goal.status === "CANCELLED") {
        return "CANCELLED";
    }
    if (new Prisma.Decimal(goal.currentAmount).gte(goal.targetAmount)) {
        return "COMPLETED";
    }
    if (isOverdue(goal, now)) {
        return "OVERDUE";
    }
    return "ACTIVE";
}
function nextStoredStatus(current, target, existingStatus) {
    if (existingStatus === "CANCELLED") {
        return "CANCELLED";
    }
    return current.gte(target) ? "COMPLETED" : "ACTIVE";
}
function serializeGoal(goal, now) {
    const target = new Prisma.Decimal(goal.targetAmount);
    const current = new Prisma.Decimal(goal.currentAmount);
    const remaining = target.minus(current);
    const clampedRemaining = remaining.lt(0)
        ? new Prisma.Decimal(0)
        : remaining;
    const progress = target.gt(0)
        ? current.div(target).times(100)
        : new Prisma.Decimal(0);
    const clampedProgress = progress.lt(0)
        ? new Prisma.Decimal(0)
        : progress.gt(100)
            ? new Prisma.Decimal(100)
            : progress;
    const status = displayStatus(goal, now);
    return {
        id: goal.id,
        name: goal.name,
        description: goal.description,
        targetAmount: target.toFixed(2),
        currentAmount: current.toFixed(2),
        remainingAmount: clampedRemaining.toFixed(2),
        progressPercentage: clampedProgress.toFixed(2),
        currency: goal.currency,
        targetDate: goal.deadline?.toISOString() ?? null,
        status,
        isCompleted: status === "COMPLETED",
        isOverdue: status === "OVERDUE",
        createdAt: goal.createdAt.toISOString(),
        updatedAt: goal.updatedAt.toISOString(),
    };
}
function serializeContribution(contribution) {
    return {
        id: contribution.id,
        amount: formatMoney(contribution.amount),
        type: contribution.type,
        note: contribution.note,
        occurredAt: contribution.occurredAt.toISOString(),
        createdAt: contribution.createdAt.toISOString(),
        goalId: contribution.goalId,
        reversesContributionId: contribution.reversesContributionId,
    };
}
function assertValidDeadline(deadline) {
    if (deadline && Number.isNaN(deadline.getTime())) {
        throw new SavingsError("Invalid target date.");
    }
}
async function getOwnedGoal(tx, userId, savingsGoalId) {
    const goal = await tx.savingsGoal.findFirst({
        where: { id: savingsGoalId, userId },
    });
    if (!goal) {
        throw new SavingsError("Savings goal not found.");
    }
    return goal;
}
function success(text, data) {
    return {
        content: [
            {
                type: "text",
                text: JSON.stringify({ message: text, ...data }),
            },
        ],
    };
}
function failure(error, fallback) {
    if (error instanceof SavingsError) {
        return {
            content: [{ type: "text", text: error.message }],
            isError: true,
        };
    }
    console.error("Savings goal operation failed:", error instanceof Error ? error.message : error);
    return {
        content: [{ type: "text", text: fallback }],
        isError: true,
    };
}
export function registerSavingsGoalTools(server, auth0Sub) {
    server.registerTool("create_savings_goal", {
        description: "Create a savings goal for the authenticated user. An optional initial amount is recorded as an opening deposit. Never creates transactions.",
        inputSchema: z.object({
            name: nameSchema,
            description: descriptionSchema.optional(),
            targetAmount: moneySchema,
            currency: currencySchema.optional(),
            initialAmount: moneySchema.optional(),
            deadline: deadlineSchema.optional(),
        }),
    }, async ({ name, description, targetAmount, currency, initialAmount, deadline, }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const target = toMoney(targetAmount);
            const initial = initialAmount ? toMoney(initialAmount) : toMoney("0.00");
            const resolvedCurrency = currency ?? "BDT";
            const targetDate = deadline ? new Date(deadline) : null;
            assertValidDeadline(targetDate);
            if (initial.gt(target)) {
                throw new SavingsError("Initial amount cannot exceed the target amount.");
            }
            const status = nextStoredStatus(initial, target, "ACTIVE");
            const goal = await prisma.$transaction(async (tx) => {
                const created = await tx.savingsGoal.create({
                    data: {
                        name,
                        description,
                        targetAmount: target.toFixed(2),
                        currentAmount: initial.toFixed(2),
                        currency: resolvedCurrency,
                        deadline: targetDate,
                        status,
                        userId: user.id,
                    },
                });
                if (initial.gt(0)) {
                    await tx.savingsContribution.create({
                        data: {
                            amount: initial.toFixed(2),
                            type: "DEPOSIT",
                            note: "Initial amount",
                            userId: user.id,
                            goalId: created.id,
                        },
                    });
                }
                return created;
            });
            return success("Savings goal created successfully", {
                savingsGoal: serializeGoal(goal, new Date()),
            });
        }
        catch (error) {
            return failure(error, "Failed to create savings goal");
        }
    });
    server.registerTool("list_savings_goals", {
        description: "List savings goals belonging to the authenticated user with progress information.",
        inputSchema: z.object({
            status: filterStatusSchema.optional(),
            limit: z.number().int().min(1).max(100).default(20),
        }),
    }, async ({ status, limit }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const now = new Date();
            const statusWhere = status === "ACTIVE"
                ? {
                    status: "ACTIVE",
                    OR: [{ deadline: null }, { deadline: { gte: now } }],
                }
                : status === "OVERDUE"
                    ? {
                        status: "ACTIVE",
                        deadline: { lt: now },
                    }
                    : status
                        ? { status }
                        : {};
            const goals = await prisma.savingsGoal.findMany({
                where: {
                    userId: user.id,
                    ...statusWhere,
                },
                orderBy: { createdAt: "desc" },
                take: limit,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            total: goals.length,
                            savingsGoals: goals.map((goal) => serializeGoal(goal, now)),
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return failure(error, "Failed to retrieve savings goals");
        }
    });
    server.registerTool("get_savings_goal", {
        description: "Retrieve a savings goal belonging to the authenticated user, including progress information.",
        inputSchema: z.object({
            savingsGoalId: idSchema,
        }),
    }, async ({ savingsGoalId }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const goal = await prisma.savingsGoal.findFirst({
                where: { id: savingsGoalId, userId: user.id },
            });
            if (!goal) {
                throw new SavingsError("Savings goal not found.");
            }
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            savingsGoal: serializeGoal(goal, new Date()),
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return failure(error, "Failed to retrieve savings goal");
        }
    });
    server.registerTool("update_savings_goal", {
        description: "Update a savings goal belonging to the authenticated user. Currency cannot be changed.",
        inputSchema: z.object({
            savingsGoalId: idSchema,
            name: nameSchema.optional(),
            description: descriptionSchema.nullable().optional(),
            targetAmount: moneySchema.optional(),
            deadline: deadlineSchema.nullable().optional(),
        }),
    }, async ({ savingsGoalId, name, description, targetAmount, deadline, }) => {
        try {
            if (name === undefined &&
                description === undefined &&
                targetAmount === undefined &&
                deadline === undefined) {
                throw new SavingsError("At least one field must be provided.");
            }
            const user = await getAuthenticatedUser(auth0Sub);
            const goal = await prisma.$transaction(async (tx) => {
                const existing = await getOwnedGoal(tx, user.id, savingsGoalId);
                const existingTarget = new Prisma.Decimal(existing.targetAmount);
                const existingCurrent = new Prisma.Decimal(existing.currentAmount);
                const nextTarget = targetAmount
                    ? toMoney(targetAmount)
                    : existingTarget;
                if (nextTarget.lt(existingCurrent)) {
                    throw new SavingsError("Target amount cannot be lower than the current saved amount.");
                }
                const nextDeadline = deadline === undefined
                    ? existing.deadline
                    : deadline === null
                        ? null
                        : new Date(deadline);
                assertValidDeadline(nextDeadline);
                const nextStatus = nextStoredStatus(existingCurrent, nextTarget, existing.status);
                const updated = await tx.savingsGoal.updateMany({
                    where: {
                        id: savingsGoalId,
                        userId: user.id,
                        currentAmount: existingCurrent,
                    },
                    data: {
                        ...(name !== undefined ? { name } : {}),
                        ...(description !== undefined ? { description } : {}),
                        ...(targetAmount !== undefined
                            ? { targetAmount: nextTarget.toFixed(2) }
                            : {}),
                        ...(deadline !== undefined ? { deadline: nextDeadline } : {}),
                        status: nextStatus,
                    },
                });
                if (updated.count !== 1) {
                    throw new SavingsError("Savings goal was modified concurrently. Please retry.");
                }
                return getOwnedGoal(tx, user.id, savingsGoalId);
            });
            return success("Savings goal updated successfully", {
                savingsGoal: serializeGoal(goal, new Date()),
            });
        }
        catch (error) {
            return failure(error, "Failed to update savings goal");
        }
    });
    server.registerTool("delete_savings_goal", {
        description: "Delete a savings goal belonging to the authenticated user. Its contribution history is removed as well.",
        inputSchema: z.object({
            savingsGoalId: idSchema,
            confirm: z.boolean(),
        }),
    }, async ({ savingsGoalId, confirm }) => {
        try {
            if (!confirm) {
                throw new SavingsError("Deletion requires explicit confirmation.");
            }
            const user = await getAuthenticatedUser(auth0Sub);
            const result = await prisma.savingsGoal.deleteMany({
                where: { id: savingsGoalId, userId: user.id },
            });
            if (result.count !== 1) {
                throw new SavingsError("Savings goal not found.");
            }
            return success("Savings goal deleted successfully", {
                savingsGoalId,
            });
        }
        catch (error) {
            return failure(error, "Failed to delete savings goal");
        }
    });
    server.registerTool("add_savings_contribution", {
        description: "Record money saved toward a goal. This is a goal-ledger entry only: it never creates transactions or changes account balances.",
        inputSchema: z.object({
            savingsGoalId: idSchema,
            amount: moneySchema,
            note: descriptionSchema.optional(),
            idempotencyKey: idempotencyKeySchema.optional(),
        }),
    }, async ({ savingsGoalId, amount, note, idempotencyKey }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const deposit = toMoney(amount);
            const result = await prisma.$transaction(async (tx) => {
                const goal = await getOwnedGoal(tx, user.id, savingsGoalId);
                if (goal.status === "CANCELLED") {
                    throw new SavingsError("Cannot contribute to a cancelled savings goal.");
                }
                if (idempotencyKey) {
                    const existing = await tx.savingsContribution.findFirst({
                        where: { userId: user.id, idempotencyKey },
                    });
                    if (existing) {
                        if (existing.goalId !== savingsGoalId) {
                            throw new SavingsError("Idempotency key was already used for another savings goal.");
                        }
                        if (!new Prisma.Decimal(existing.amount).equals(deposit)) {
                            throw new SavingsError("Idempotency key was already used with a different amount.");
                        }
                        return { goal, contribution: existing };
                    }
                }
                const current = new Prisma.Decimal(goal.currentAmount);
                const target = new Prisma.Decimal(goal.targetAmount);
                const nextCurrent = current.plus(deposit);
                if (nextCurrent.gt(target)) {
                    throw new SavingsError("Contribution exceeds the remaining target amount.");
                }
                const nextStatus = nextStoredStatus(nextCurrent, target, goal.status);
                const contribution = await tx.savingsContribution.create({
                    data: {
                        amount: deposit.toFixed(2),
                        type: "DEPOSIT",
                        note,
                        idempotencyKey,
                        userId: user.id,
                        goalId: savingsGoalId,
                    },
                });
                const updated = await tx.savingsGoal.updateMany({
                    where: {
                        id: savingsGoalId,
                        userId: user.id,
                        currentAmount: current,
                    },
                    data: {
                        currentAmount: nextCurrent.toFixed(2),
                        status: nextStatus,
                    },
                });
                if (updated.count !== 1) {
                    throw new SavingsError("Savings goal was modified concurrently. Please retry.");
                }
                return {
                    goal: await getOwnedGoal(tx, user.id, savingsGoalId),
                    contribution,
                };
            });
            return success("Contribution added successfully", {
                savingsGoal: serializeGoal(result.goal, new Date()),
                contribution: serializeContribution(result.contribution),
            });
        }
        catch (error) {
            return failure(error, "Failed to add savings contribution");
        }
    });
    server.registerTool("withdraw_savings_contribution", {
        description: "Withdraw money previously saved toward a goal. Optionally reverse a specific deposit. Never creates transactions or changes account balances.",
        inputSchema: z.object({
            savingsGoalId: idSchema,
            amount: moneySchema,
            contributionId: idSchema.optional(),
            note: descriptionSchema.optional(),
        }),
    }, async ({ savingsGoalId, amount, contributionId, note }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const withdrawal = toMoney(amount);
            const result = await prisma.$transaction(async (tx) => {
                const goal = await getOwnedGoal(tx, user.id, savingsGoalId);
                if (goal.status === "CANCELLED") {
                    throw new SavingsError("Cannot withdraw from a cancelled savings goal.");
                }
                const current = new Prisma.Decimal(goal.currentAmount);
                const target = new Prisma.Decimal(goal.targetAmount);
                if (withdrawal.gt(current)) {
                    throw new SavingsError("Withdrawal exceeds the current saved amount.");
                }
                if (contributionId) {
                    const deposit = await tx.savingsContribution.findFirst({
                        where: {
                            id: contributionId,
                            userId: user.id,
                            goalId: savingsGoalId,
                        },
                    });
                    if (!deposit || deposit.type !== "DEPOSIT") {
                        throw new SavingsError("Contribution not found.");
                    }
                    const reversals = await tx.savingsContribution.findMany({
                        where: {
                            userId: user.id,
                            goalId: savingsGoalId,
                            type: "WITHDRAWAL",
                            reversesContributionId: contributionId,
                        },
                    });
                    const alreadyReversed = sumMoney(reversals.map((entry) => new Prisma.Decimal(entry.amount)));
                    const reversible = new Prisma.Decimal(deposit.amount).minus(alreadyReversed);
                    if (withdrawal.gt(reversible)) {
                        throw new SavingsError("Withdrawal exceeds the reversible amount of this contribution.");
                    }
                }
                const nextCurrent = current.minus(withdrawal);
                if (nextCurrent.lt(0)) {
                    throw new SavingsError("Withdrawal would make the saved amount negative.");
                }
                const nextStatus = nextStoredStatus(nextCurrent, target, goal.status);
                const contribution = await tx.savingsContribution.create({
                    data: {
                        amount: withdrawal.toFixed(2),
                        type: "WITHDRAWAL",
                        note,
                        reversesContributionId: contributionId ?? null,
                        userId: user.id,
                        goalId: savingsGoalId,
                    },
                });
                const updated = await tx.savingsGoal.updateMany({
                    where: {
                        id: savingsGoalId,
                        userId: user.id,
                        currentAmount: current,
                    },
                    data: {
                        currentAmount: nextCurrent.toFixed(2),
                        status: nextStatus,
                    },
                });
                if (updated.count !== 1) {
                    throw new SavingsError("Savings goal was modified concurrently. Please retry.");
                }
                return {
                    goal: await getOwnedGoal(tx, user.id, savingsGoalId),
                    contribution,
                };
            });
            return success("Withdrawal recorded successfully", {
                savingsGoal: serializeGoal(result.goal, new Date()),
                contribution: serializeContribution(result.contribution),
            });
        }
        catch (error) {
            return failure(error, "Failed to withdraw savings contribution");
        }
    });
    server.registerTool("list_savings_contributions", {
        description: "List contribution history for a savings goal belonging to the authenticated user.",
        inputSchema: z.object({
            savingsGoalId: idSchema,
            type: contributionTypeSchema.optional(),
            limit: z.number().int().min(1).max(100).default(20),
        }),
    }, async ({ savingsGoalId, type, limit }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            await getOwnedGoal(prisma, user.id, savingsGoalId);
            const contributions = await prisma.savingsContribution.findMany({
                where: {
                    userId: user.id,
                    goalId: savingsGoalId,
                    ...(type ? { type } : {}),
                },
                orderBy: { occurredAt: "desc" },
                take: limit,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            total: contributions.length,
                            contributions: contributions.map(serializeContribution),
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return failure(error, "Failed to retrieve savings contributions");
        }
    });
    server.registerTool("get_savings_goal_summary", {
        description: "Summarize savings goals for the authenticated user, grouped by currency.",
        inputSchema: z.object({
            currency: currencySchema.optional(),
        }),
    }, async ({ currency }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const now = new Date();
            const goals = await prisma.savingsGoal.findMany({
                where: {
                    userId: user.id,
                    ...(currency ? { currency } : {}),
                },
            });
            const counts = {
                total: goals.length,
                active: 0,
                completed: 0,
                overdue: 0,
                cancelled: 0,
            };
            const byCurrency = new Map();
            for (const goal of goals) {
                const status = displayStatus(goal, now);
                if (status === "ACTIVE")
                    counts.active += 1;
                else if (status === "COMPLETED")
                    counts.completed += 1;
                else if (status === "OVERDUE")
                    counts.overdue += 1;
                else
                    counts.cancelled += 1;
                const group = byCurrency.get(goal.currency) ?? {
                    target: [],
                    saved: [],
                };
                group.target.push(new Prisma.Decimal(goal.targetAmount));
                group.saved.push(new Prisma.Decimal(goal.currentAmount));
                byCurrency.set(goal.currency, group);
            }
            const totals = Array.from(byCurrency.entries())
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([groupCurrency, group]) => {
                const totalTarget = sumMoney(group.target);
                const totalSaved = sumMoney(group.saved);
                const totalRemaining = totalTarget.minus(totalSaved);
                const clampedRemaining = totalRemaining.lt(0)
                    ? new Prisma.Decimal(0)
                    : totalRemaining;
                const progress = totalTarget.gt(0)
                    ? totalSaved.div(totalTarget).times(100)
                    : new Prisma.Decimal(0);
                const clampedProgress = progress.gt(100)
                    ? new Prisma.Decimal(100)
                    : progress.lt(0)
                        ? new Prisma.Decimal(0)
                        : progress;
                return {
                    currency: groupCurrency,
                    totalTarget: totalTarget.toFixed(2),
                    totalSaved: totalSaved.toFixed(2),
                    totalRemaining: clampedRemaining.toFixed(2),
                    overallProgress: clampedProgress.toFixed(2),
                };
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({ counts, totals }),
                    },
                ],
            };
        }
        catch (error) {
            return failure(error, "Failed to retrieve savings goal summary");
        }
    });
}
