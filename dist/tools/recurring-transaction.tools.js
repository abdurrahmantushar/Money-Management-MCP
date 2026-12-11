import * as z from "zod/v4";
import { prisma } from "../database/prisma.js";
import { getAuthenticatedUser } from "../services/user.service.js";
import { Prisma } from "../generated/prisma/client.js";
import { firstOccurrenceOnOrAfter, } from "../utils/recurrence.js";
const recurringTransactionInclude = {
    account: {
        select: {
            id: true,
            name: true,
            type: true,
            currency: true,
        },
    },
    category: {
        select: {
            id: true,
            name: true,
            type: true,
        },
    },
};
const recurringTransactionIdSchema = z.string().min(1);
const typeSchema = z.enum(["INCOME", "EXPENSE"]);
const frequencySchema = z.enum(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]);
const dateSchema = z.string().datetime();
function serializeRecurringTransaction(recurringTransaction) {
    return {
        id: recurringTransaction.id,
        amount: recurringTransaction.amount.toFixed(2),
        type: recurringTransaction.type,
        description: recurringTransaction.description,
        frequency: recurringTransaction.frequency,
        startDate: recurringTransaction.startDate.toISOString(),
        nextOccurrence: recurringTransaction.nextOccurrence.toISOString(),
        endDate: recurringTransaction.endDate?.toISOString() ?? null,
        isActive: recurringTransaction.isActive,
        pausedAt: recurringTransaction.pausedAt?.toISOString() ?? null,
        account: recurringTransaction.account,
        category: recurringTransaction.category,
        createdAt: recurringTransaction.createdAt.toISOString(),
        updatedAt: recurringTransaction.updatedAt.toISOString(),
    };
}
function assertValidSchedule(startDate, endDate) {
    if (Number.isNaN(startDate.getTime())) {
        throw new Error("Invalid start date.");
    }
    if (endDate && Number.isNaN(endDate.getTime())) {
        throw new Error("Invalid end date.");
    }
    if (endDate && endDate.getTime() <= startDate.getTime()) {
        throw new Error("endDate must be after startDate.");
    }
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
async function getCategoryForType(userId, categoryId, type) {
    const category = await prisma.category.findFirst({
        where: {
            id: categoryId,
            userId,
        },
    });
    if (!category) {
        throw new Error("Category not found.");
    }
    if (category.type !== type) {
        throw new Error(`Only ${type} categories can be used for ${type} recurring transactions.`);
    }
    return category;
}
export function registerRecurringTransactionTools(server, auth0Sub) {
    server.registerTool("create_recurring_transaction", {
        description: "Create a recurring income or expense schedule for the authenticated user. Does not create transactions.",
        inputSchema: z.object({
            accountId: z.string().min(1),
            categoryId: z.string().min(1).optional(),
            amount: z.number().positive(),
            type: typeSchema,
            frequency: frequencySchema,
            startDate: dateSchema,
            endDate: dateSchema.optional(),
            description: z.string().max(500).optional(),
        }),
    }, async ({ accountId, categoryId, amount, type, frequency, startDate, endDate, description, }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            await getOwnedAccount(user.id, accountId);
            if (categoryId) {
                await getCategoryForType(user.id, categoryId, type);
            }
            const start = new Date(startDate);
            const end = endDate ? new Date(endDate) : null;
            assertValidSchedule(start, end);
            const recurringTransaction = await prisma.recurringTransaction.create({
                data: {
                    amount: new Prisma.Decimal(amount).toFixed(2),
                    type,
                    description,
                    frequency,
                    startDate: start,
                    nextOccurrence: start,
                    endDate: end,
                    isActive: true,
                    userId: user.id,
                    accountId,
                    categoryId,
                },
                include: recurringTransactionInclude,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Recurring transaction created successfully",
                            recurringTransaction: serializeRecurringTransaction(recurringTransaction),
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
                            : "Failed to create recurring transaction",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("list_recurring_transactions", {
        description: "List recurring transaction schedules belonging to the authenticated user.",
        inputSchema: z.object({
            type: typeSchema.optional(),
            frequency: frequencySchema.optional(),
            accountId: z.string().min(1).optional(),
            categoryId: z.string().min(1).optional(),
            isActive: z.boolean().optional(),
            dueBefore: dateSchema.optional(),
            limit: z.number().int().min(1).max(100).default(20),
        }),
    }, async ({ type, frequency, accountId, categoryId, isActive, dueBefore, limit, }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            if (accountId) {
                await getOwnedAccount(user.id, accountId);
            }
            if (categoryId) {
                const category = await prisma.category.findFirst({
                    where: {
                        id: categoryId,
                        userId: user.id,
                    },
                });
                if (!category) {
                    throw new Error("Category not found.");
                }
            }
            const recurringTransactions = await prisma.recurringTransaction.findMany({
                where: {
                    userId: user.id,
                    ...(type ? { type } : {}),
                    ...(frequency ? { frequency } : {}),
                    ...(accountId ? { accountId } : {}),
                    ...(categoryId ? { categoryId } : {}),
                    ...(isActive !== undefined ? { isActive } : {}),
                    ...(dueBefore
                        ? { nextOccurrence: { lte: new Date(dueBefore) } }
                        : {}),
                },
                include: recurringTransactionInclude,
                orderBy: {
                    nextOccurrence: "asc",
                },
                take: limit,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            total: recurringTransactions.length,
                            recurringTransactions: recurringTransactions.map(serializeRecurringTransaction),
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
                            : "Failed to retrieve recurring transactions",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("get_recurring_transaction", {
        description: "Retrieve a recurring transaction schedule belonging to the authenticated user.",
        inputSchema: z.object({
            recurringTransactionId: recurringTransactionIdSchema,
        }),
    }, async ({ recurringTransactionId }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const recurringTransaction = await prisma.recurringTransaction.findFirst({
                where: {
                    id: recurringTransactionId,
                    userId: user.id,
                },
                include: recurringTransactionInclude,
            });
            if (!recurringTransaction) {
                throw new Error("Recurring transaction not found.");
            }
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            recurringTransaction: serializeRecurringTransaction(recurringTransaction),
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
                            : "Failed to retrieve recurring transaction",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("update_recurring_transaction", {
        description: "Update a recurring transaction schedule belonging to the authenticated user.",
        inputSchema: z.object({
            recurringTransactionId: recurringTransactionIdSchema,
            accountId: z.string().min(1).optional(),
            categoryId: z.string().min(1).nullable().optional(),
            amount: z.number().positive().optional(),
            type: typeSchema.optional(),
            frequency: frequencySchema.optional(),
            startDate: dateSchema.optional(),
            endDate: dateSchema.nullable().optional(),
            description: z.string().max(500).nullable().optional(),
        }),
    }, async ({ recurringTransactionId, accountId, categoryId, amount, type, frequency, startDate, endDate, description, }) => {
        try {
            if (accountId === undefined &&
                categoryId === undefined &&
                amount === undefined &&
                type === undefined &&
                frequency === undefined &&
                startDate === undefined &&
                endDate === undefined &&
                description === undefined) {
                throw new Error("At least one field must be provided.");
            }
            const user = await getAuthenticatedUser(auth0Sub);
            const existing = await prisma.recurringTransaction.findFirst({
                where: {
                    id: recurringTransactionId,
                    userId: user.id,
                },
                include: recurringTransactionInclude,
            });
            if (!existing) {
                throw new Error("Recurring transaction not found.");
            }
            const nextType = type ?? existing.type;
            const nextCategoryId = categoryId === undefined ? existing.categoryId : categoryId;
            const nextStartDate = startDate ? new Date(startDate) : existing.startDate;
            const nextEndDate = endDate === undefined
                ? existing.endDate
                : endDate === null
                    ? null
                    : new Date(endDate);
            const nextFrequency = frequency ?? existing.frequency;
            if (accountId !== undefined) {
                await getOwnedAccount(user.id, accountId);
            }
            if (nextCategoryId) {
                await getCategoryForType(user.id, nextCategoryId, nextType);
            }
            assertValidSchedule(nextStartDate, nextEndDate);
            let nextOccurrence = existing.nextOccurrence;
            if (startDate !== undefined) {
                nextOccurrence = nextStartDate;
            }
            else if (frequency !== undefined) {
                nextOccurrence = firstOccurrenceOnOrAfter(nextStartDate, nextFrequency, existing.nextOccurrence);
            }
            if (nextEndDate &&
                nextOccurrence.getTime() > nextEndDate.getTime()) {
                throw new Error("The recurring transaction has no occurrences within its end date.");
            }
            const recurringTransaction = await prisma.recurringTransaction.update({
                where: {
                    id: recurringTransactionId,
                },
                data: {
                    ...(accountId !== undefined ? { accountId } : {}),
                    ...(categoryId !== undefined ? { categoryId } : {}),
                    ...(amount !== undefined
                        ? { amount: new Prisma.Decimal(amount).toFixed(2) }
                        : {}),
                    ...(type !== undefined ? { type } : {}),
                    ...(frequency !== undefined ? { frequency } : {}),
                    ...(startDate !== undefined ? { startDate: nextStartDate } : {}),
                    ...(endDate !== undefined ? { endDate: nextEndDate } : {}),
                    ...(description !== undefined ? { description } : {}),
                    nextOccurrence,
                },
                include: recurringTransactionInclude,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Recurring transaction updated successfully",
                            recurringTransaction: serializeRecurringTransaction(recurringTransaction),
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
                            : "Failed to update recurring transaction",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("delete_recurring_transaction", {
        description: "Delete a recurring transaction schedule belonging to the authenticated user.",
        inputSchema: z.object({
            recurringTransactionId: recurringTransactionIdSchema,
            confirm: z.boolean(),
        }),
    }, async ({ recurringTransactionId, confirm }) => {
        try {
            if (!confirm) {
                throw new Error("Deletion requires explicit confirmation.");
            }
            const user = await getAuthenticatedUser(auth0Sub);
            const recurringTransaction = await prisma.recurringTransaction.findFirst({
                where: {
                    id: recurringTransactionId,
                    userId: user.id,
                },
            });
            if (!recurringTransaction) {
                throw new Error("Recurring transaction not found.");
            }
            await prisma.recurringTransaction.delete({
                where: {
                    id: recurringTransactionId,
                },
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Recurring transaction deleted successfully",
                            recurringTransactionId,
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
                            : "Failed to delete recurring transaction",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("pause_recurring_transaction", {
        description: "Pause a recurring transaction schedule belonging to the authenticated user.",
        inputSchema: z.object({
            recurringTransactionId: recurringTransactionIdSchema,
        }),
    }, async ({ recurringTransactionId }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const existing = await prisma.recurringTransaction.findFirst({
                where: {
                    id: recurringTransactionId,
                    userId: user.id,
                },
                include: recurringTransactionInclude,
            });
            if (!existing) {
                throw new Error("Recurring transaction not found.");
            }
            if (!existing.isActive) {
                throw new Error("Recurring transaction is already paused.");
            }
            const recurringTransaction = await prisma.recurringTransaction.update({
                where: {
                    id: recurringTransactionId,
                },
                data: {
                    isActive: false,
                    pausedAt: new Date(),
                },
                include: recurringTransactionInclude,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Recurring transaction paused successfully",
                            recurringTransaction: serializeRecurringTransaction(recurringTransaction),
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
                            : "Failed to pause recurring transaction",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("resume_recurring_transaction", {
        description: "Resume a paused recurring transaction schedule belonging to the authenticated user. Does not generate missed transactions.",
        inputSchema: z.object({
            recurringTransactionId: recurringTransactionIdSchema,
        }),
    }, async ({ recurringTransactionId }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const existing = await prisma.recurringTransaction.findFirst({
                where: {
                    id: recurringTransactionId,
                    userId: user.id,
                },
                include: recurringTransactionInclude,
            });
            if (!existing) {
                throw new Error("Recurring transaction not found.");
            }
            if (existing.isActive) {
                throw new Error("Recurring transaction is already active.");
            }
            const now = new Date();
            let nextOccurrence = existing.nextOccurrence;
            if (nextOccurrence.getTime() <= now.getTime()) {
                nextOccurrence = firstOccurrenceOnOrAfter(existing.startDate, existing.frequency, new Date(now.getTime() + 1));
            }
            if (existing.endDate &&
                nextOccurrence.getTime() > existing.endDate.getTime()) {
                throw new Error("Recurring transaction has no future occurrences.");
            }
            const recurringTransaction = await prisma.recurringTransaction.update({
                where: {
                    id: recurringTransactionId,
                },
                data: {
                    isActive: true,
                    pausedAt: null,
                    nextOccurrence,
                },
                include: recurringTransactionInclude,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Recurring transaction resumed successfully",
                            recurringTransaction: serializeRecurringTransaction(recurringTransaction),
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
                            : "Failed to resume recurring transaction",
                    },
                ],
                isError: true,
            };
        }
    });
}
