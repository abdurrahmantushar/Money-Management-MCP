import * as z from "zod/v4";
import { prisma } from "../database/prisma.js";
import { getAuthenticatedUser } from "../services/user.service.js";
import { Prisma } from "../generated/prisma/client.js";
const budgetInclude = {
    category: {
        select: {
            id: true,
            name: true,
            type: true,
        },
    },
    account: {
        select: {
            id: true,
            name: true,
            type: true,
            currency: true,
        },
    },
};
const budgetIdSchema = z.string().min(1);
const periodSchema = z.enum(["WEEKLY", "MONTHLY", "YEARLY", "CUSTOM"]);
const dateSchema = z.string().datetime();
const currencySchema = z.string().length(3);
function serializeBudget(budget) {
    return {
        id: budget.id,
        name: budget.name,
        amount: budget.amount.toFixed(2),
        currency: budget.currency,
        period: budget.period,
        startDate: budget.startDate.toISOString(),
        endDate: budget.endDate.toISOString(),
        category: budget.category,
        account: budget.account,
    };
}
function endOfDay(date) {
    const result = new Date(date);
    result.setUTCHours(23, 59, 59, 999);
    return result;
}
function derivePeriodEnd(period, startDate) {
    switch (period) {
        case "WEEKLY": {
            const result = new Date(startDate);
            result.setUTCDate(result.getUTCDate() + 6);
            return endOfDay(result);
        }
        case "MONTHLY":
            return new Date(Date.UTC(startDate.getUTCFullYear(), startDate.getUTCMonth() + 1, 0, 23, 59, 59, 999));
        case "YEARLY":
            return new Date(Date.UTC(startDate.getUTCFullYear(), 11, 31, 23, 59, 59, 999));
        default:
            return null;
    }
}
function ensureValidRange(startDate, endDate) {
    if (Number.isNaN(startDate.getTime()) ||
        Number.isNaN(endDate.getTime())) {
        throw new Error("Invalid date range.");
    }
    if (endDate.getTime() <= startDate.getTime()) {
        throw new Error("endDate must be after startDate.");
    }
}
async function getExpenseCategory(userId, categoryId) {
    const category = await prisma.category.findFirst({
        where: {
            id: categoryId,
            userId,
        },
    });
    if (!category) {
        throw new Error("Category not found.");
    }
    if (category.type !== "EXPENSE") {
        throw new Error("Only EXPENSE categories can be used for budgets.");
    }
    return category;
}
async function getOwnedAccount(userId, accountId) {
    const account = await prisma.account.findFirst({
        where: {
            id: accountId,
            userId,
        },
    });
    if (!account) {
        throw new Error("Account not found.");
    }
    return account;
}
function buildSpendingWhere(userId, budget) {
    return {
        userId,
        type: "EXPENSE",
        date: {
            gte: budget.startDate,
            lte: budget.endDate,
        },
        ...(budget.categoryId ? { categoryId: budget.categoryId } : {}),
        ...(budget.accountId
            ? { accountId: budget.accountId }
            : { account: { currency: budget.currency } }),
    };
}
async function getBudgetSpending(userId, budget) {
    return prisma.transaction.aggregate({
        where: buildSpendingWhere(userId, budget),
        _sum: {
            amount: true,
        },
        _count: {
            _all: true,
        },
    });
}
function calculateBudgetTotals(amount, totalSpent) {
    if (amount.lte(0)) {
        throw new Error("Budget amount must be greater than zero.");
    }
    const remaining = new Prisma.Decimal(amount).minus(totalSpent);
    const spentPercentage = new Prisma.Decimal(totalSpent)
        .div(amount)
        .times(100);
    return { remaining, spentPercentage };
}
function getProgressStatus(totalSpent, amount, spentPercentage) {
    if (totalSpent.gt(amount)) {
        return "OVER_BUDGET";
    }
    if (spentPercentage.gte(80)) {
        return "WARNING";
    }
    return "ON_TRACK";
}
function getTimeProgress(startDate, endDate) {
    const now = Date.now();
    const total = endDate.getTime() - startDate.getTime();
    const elapsed = Math.min(Math.max(now - startDate.getTime(), 0), total);
    const timePercentage = total <= 0 ? 0 : (elapsed / total) * 100;
    return {
        timePercentage: timePercentage.toFixed(2),
        daysRemaining: Math.max(0, Math.ceil((endDate.getTime() - now) / 86400000)),
    };
}
export function registerBudgetTools(server, auth0Sub) {
    server.registerTool("create_budget", {
        description: "Create a budget for the authenticated user.",
        inputSchema: z.object({
            name: z.string().min(1).max(100),
            amount: z.number().positive(),
            currency: currencySchema.optional(),
            period: periodSchema,
            startDate: dateSchema,
            endDate: dateSchema.optional(),
            categoryId: z.string().min(1).optional(),
            accountId: z.string().min(1).optional(),
        }),
    }, async ({ name, amount, currency, period, startDate, endDate, categoryId, accountId, }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const start = new Date(startDate);
            let account = null;
            if (accountId) {
                account = await getOwnedAccount(user.id, accountId);
            }
            if (categoryId) {
                await getExpenseCategory(user.id, categoryId);
            }
            const resolvedCurrency = (currency ?? account?.currency ?? "BDT").toUpperCase();
            if (account &&
                resolvedCurrency !== account.currency.toUpperCase()) {
                throw new Error("Budget currency must match the account currency.");
            }
            let end = null;
            if (period === "CUSTOM") {
                if (!endDate) {
                    throw new Error("endDate is required for CUSTOM budgets.");
                }
                end = new Date(endDate);
            }
            else {
                end = endDate
                    ? new Date(endDate)
                    : derivePeriodEnd(period, start);
            }
            if (!end) {
                throw new Error("Unable to determine the budget end date.");
            }
            ensureValidRange(start, end);
            const budget = await prisma.budget.create({
                data: {
                    name,
                    amount: amount.toFixed(2),
                    currency: resolvedCurrency,
                    period,
                    startDate: start,
                    endDate: end,
                    userId: user.id,
                    categoryId,
                    accountId,
                },
                include: budgetInclude,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Budget created successfully",
                            budget: serializeBudget(budget),
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: error instanceof Error
                            ? error.message
                            : "Failed to create budget",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("list_budgets", {
        description: "List budgets belonging to the authenticated user.",
        inputSchema: z.object({
            period: periodSchema.optional(),
            categoryId: z.string().min(1).optional(),
            accountId: z.string().min(1).optional(),
            activeOn: dateSchema.optional(),
            limit: z.number().int().min(1).max(100).default(20),
        }),
    }, async ({ period, categoryId, accountId, activeOn, limit }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            if (categoryId) {
                await getExpenseCategory(user.id, categoryId);
            }
            if (accountId) {
                await getOwnedAccount(user.id, accountId);
            }
            const activeOnDate = activeOn ? new Date(activeOn) : null;
            const budgets = await prisma.budget.findMany({
                where: {
                    userId: user.id,
                    ...(period ? { period } : {}),
                    ...(categoryId ? { categoryId } : {}),
                    ...(accountId ? { accountId } : {}),
                    ...(activeOnDate
                        ? {
                            startDate: { lte: activeOnDate },
                            endDate: { gte: activeOnDate },
                        }
                        : {}),
                },
                include: budgetInclude,
                orderBy: {
                    startDate: "desc",
                },
                take: limit,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            total: budgets.length,
                            budgets: budgets.map(serializeBudget),
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: error instanceof Error
                            ? error.message
                            : "Failed to retrieve budgets",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("get_budget", {
        description: "Retrieve a budget belonging to the authenticated user.",
        inputSchema: z.object({
            budgetId: budgetIdSchema,
        }),
    }, async ({ budgetId }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const budget = await prisma.budget.findFirst({
                where: {
                    id: budgetId,
                    userId: user.id,
                },
                include: budgetInclude,
            });
            if (!budget) {
                throw new Error("Budget not found.");
            }
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            budget: serializeBudget(budget),
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: error instanceof Error
                            ? error.message
                            : "Failed to retrieve budget",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("update_budget", {
        description: "Update a budget belonging to the authenticated user.",
        inputSchema: z.object({
            budgetId: budgetIdSchema,
            name: z.string().min(1).max(100).optional(),
            amount: z.number().positive().optional(),
            currency: currencySchema.optional(),
            period: periodSchema.optional(),
            startDate: dateSchema.optional(),
            endDate: dateSchema.optional(),
            categoryId: z.string().min(1).nullable().optional(),
            accountId: z.string().min(1).nullable().optional(),
        }),
    }, async ({ budgetId, name, amount, currency, period, startDate, endDate, categoryId, accountId, }) => {
        try {
            if (name === undefined &&
                amount === undefined &&
                currency === undefined &&
                period === undefined &&
                startDate === undefined &&
                endDate === undefined &&
                categoryId === undefined &&
                accountId === undefined) {
                throw new Error("At least one field must be provided.");
            }
            const user = await getAuthenticatedUser(auth0Sub);
            const existingBudget = await prisma.budget.findFirst({
                where: {
                    id: budgetId,
                    userId: user.id,
                },
                include: budgetInclude,
            });
            if (!existingBudget) {
                throw new Error("Budget not found.");
            }
            const nextCategoryId = categoryId === undefined ? existingBudget.categoryId : categoryId;
            const nextAccountId = accountId === undefined ? existingBudget.accountId : accountId;
            const nextStartDate = startDate
                ? new Date(startDate)
                : existingBudget.startDate;
            const nextEndDate = endDate
                ? new Date(endDate)
                : existingBudget.endDate;
            const nextPeriod = period ?? existingBudget.period;
            if (nextCategoryId) {
                await getExpenseCategory(user.id, nextCategoryId);
            }
            let nextCurrency = currency !== undefined
                ? currency.toUpperCase()
                : existingBudget.currency;
            if (nextAccountId) {
                const account = await getOwnedAccount(user.id, nextAccountId);
                if (currency !== undefined) {
                    if (nextCurrency !== account.currency.toUpperCase()) {
                        throw new Error("Budget currency must match the account currency.");
                    }
                }
                else if (accountId !== undefined) {
                    nextCurrency = account.currency.toUpperCase();
                }
                else if (nextCurrency.toUpperCase() !== account.currency.toUpperCase()) {
                    throw new Error("Budget currency must match the account currency.");
                }
            }
            ensureValidRange(nextStartDate, nextEndDate);
            const budget = await prisma.budget.update({
                where: {
                    id: budgetId,
                },
                data: {
                    ...(name !== undefined ? { name } : {}),
                    ...(amount !== undefined ? { amount: amount.toFixed(2) } : {}),
                    currency: nextCurrency,
                    ...(period !== undefined ? { period: nextPeriod } : {}),
                    ...(startDate !== undefined ? { startDate: nextStartDate } : {}),
                    ...(endDate !== undefined ? { endDate: nextEndDate } : {}),
                    ...(categoryId !== undefined ? { categoryId } : {}),
                    ...(accountId !== undefined ? { accountId } : {}),
                },
                include: budgetInclude,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Budget updated successfully",
                            budget: serializeBudget(budget),
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: error instanceof Error
                            ? error.message
                            : "Failed to update budget",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("delete_budget", {
        description: "Delete a budget belonging to the authenticated user.",
        inputSchema: z.object({
            budgetId: budgetIdSchema,
            confirm: z.boolean(),
        }),
    }, async ({ budgetId, confirm }) => {
        try {
            if (!confirm) {
                throw new Error("Deletion requires explicit confirmation.");
            }
            const user = await getAuthenticatedUser(auth0Sub);
            const budget = await prisma.budget.findFirst({
                where: {
                    id: budgetId,
                    userId: user.id,
                },
            });
            if (!budget) {
                throw new Error("Budget not found.");
            }
            await prisma.budget.delete({
                where: {
                    id: budgetId,
                },
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Budget deleted successfully",
                            budgetId,
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: error instanceof Error
                            ? error.message
                            : "Failed to delete budget",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("get_budget_summary", {
        description: "Get spending totals for a budget belonging to the authenticated user.",
        inputSchema: z.object({
            budgetId: budgetIdSchema,
        }),
    }, async ({ budgetId }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const budget = await prisma.budget.findFirst({
                where: {
                    id: budgetId,
                    userId: user.id,
                },
                include: budgetInclude,
            });
            if (!budget) {
                throw new Error("Budget not found.");
            }
            const spending = await getBudgetSpending(user.id, budget);
            const totalSpent = new Prisma.Decimal(spending._sum.amount ?? 0);
            const { remaining, spentPercentage } = calculateBudgetTotals(budget.amount, totalSpent);
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            budget: {
                                ...serializeBudget(budget),
                                totalSpent: totalSpent.toFixed(2),
                                remaining: remaining.toFixed(2),
                                spentPercentage: spentPercentage.toFixed(2),
                                transactionCount: spending._count._all,
                                isOverBudget: totalSpent.gt(budget.amount),
                            },
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: error instanceof Error
                            ? error.message
                            : "Failed to retrieve budget summary",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("get_budget_progress", {
        description: "Get spending progress for a budget belonging to the authenticated user.",
        inputSchema: z.object({
            budgetId: budgetIdSchema,
        }),
    }, async ({ budgetId }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const budget = await prisma.budget.findFirst({
                where: {
                    id: budgetId,
                    userId: user.id,
                },
                include: budgetInclude,
            });
            if (!budget) {
                throw new Error("Budget not found.");
            }
            const spending = await getBudgetSpending(user.id, budget);
            const totalSpent = new Prisma.Decimal(spending._sum.amount ?? 0);
            const { remaining, spentPercentage } = calculateBudgetTotals(budget.amount, totalSpent);
            const { timePercentage, daysRemaining } = getTimeProgress(budget.startDate, budget.endDate);
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            budget: {
                                ...serializeBudget(budget),
                                totalSpent: totalSpent.toFixed(2),
                                remaining: remaining.toFixed(2),
                                spentPercentage: spentPercentage.toFixed(2),
                                transactionCount: spending._count._all,
                                status: getProgressStatus(totalSpent, budget.amount, spentPercentage),
                                timePercentage,
                                daysRemaining,
                            },
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: error instanceof Error
                            ? error.message
                            : "Failed to retrieve budget progress",
                    },
                ],
                isError: true,
            };
        }
    });
}
