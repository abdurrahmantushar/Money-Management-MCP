import * as z from "zod/v4";
import { prisma } from "../database/prisma.js";
import { getAuthenticatedUser } from "../services/user.service.js";
export function registerTransactionTools(server, auth0Sub) {
    server.registerTool("create_transaction", {
        description: "Create an income or expense transaction for the authenticated user.",
        inputSchema: z.object({
            accountId: z.string().min(1),
            categoryId: z.string().min(1).optional(),
            amount: z.number().positive(),
            type: z.enum(["INCOME", "EXPENSE"]),
            description: z.string().max(500).optional(),
            date: z.string().datetime().optional(),
        }),
    }, async ({ accountId, categoryId, amount, type, description, date }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const account = await prisma.account.findFirst({
                where: {
                    id: accountId,
                    userId: user.id,
                },
            });
            if (!account) {
                throw new Error("Account not found.");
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
            const transaction = await prisma.transaction.create({
                data: {
                    amount: amount.toFixed(2),
                    type,
                    description,
                    date: date ? new Date(date) : new Date(),
                    userId: user.id,
                    accountId,
                    categoryId,
                },
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Transaction created successfully",
                            transaction: {
                                id: transaction.id,
                                amount: transaction.amount.toString(),
                                type: transaction.type,
                                description: transaction.description,
                                date: transaction.date.toISOString(),
                                accountId: transaction.accountId,
                                categoryId: transaction.categoryId,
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
                            : "Failed to create transaction",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("list_transactions", {
        description: "List financial transactions for the authenticated user.",
        inputSchema: z.object({
            type: z.enum(["INCOME", "EXPENSE"]).optional(),
            accountId: z.string().min(1).optional(),
            limit: z.number().int().min(1).max(100).default(20),
        }),
    }, async ({ type, accountId, limit }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            if (accountId) {
                const account = await prisma.account.findFirst({
                    where: {
                        id: accountId,
                        userId: user.id,
                    },
                });
                if (!account) {
                    throw new Error("Account not found.");
                }
            }
            const transactions = await prisma.transaction.findMany({
                where: {
                    userId: user.id,
                    ...(type ? { type } : {}),
                    ...(accountId ? { accountId } : {}),
                },
                include: {
                    account: {
                        select: {
                            name: true,
                            currency: true,
                        },
                    },
                    category: {
                        select: {
                            name: true,
                        },
                    },
                },
                orderBy: {
                    date: "desc",
                },
                take: limit,
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            total: transactions.length,
                            transactions: transactions.map((transaction) => ({
                                id: transaction.id,
                                amount: transaction.amount.toString(),
                                type: transaction.type,
                                description: transaction.description,
                                date: transaction.date.toISOString(),
                                account: transaction.account,
                                category: transaction.category?.name ?? null,
                            })),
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
                            : "Failed to retrieve transactions",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("get_transaction", {
        description: "Retrieve a transaction belonging to the authenticated user.",
        inputSchema: z.object({
            transactionId: z.string().min(1),
        }),
    }, async ({ transactionId }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const transaction = await prisma.transaction.findFirst({
                where: {
                    id: transactionId,
                    userId: user.id,
                },
                include: {
                    account: {
                        select: {
                            id: true,
                            name: true,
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
                },
            });
            if (!transaction) {
                throw new Error("Transaction not found.");
            }
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            transaction: {
                                id: transaction.id,
                                amount: transaction.amount.toString(),
                                type: transaction.type,
                                description: transaction.description,
                                date: transaction.date.toISOString(),
                                accountId: transaction.accountId,
                                categoryId: transaction.categoryId,
                                account: transaction.account,
                                category: transaction.category,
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
                            : "Failed to retrieve transaction",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("update_transaction", {
        description: "Update a transaction belonging to the authenticated user.",
        inputSchema: z.object({
            transactionId: z.string().min(1),
            accountId: z.string().min(1).optional(),
            categoryId: z.string().min(1).nullable().optional(),
            amount: z.number().positive().optional(),
            type: z.enum(["INCOME", "EXPENSE"]).optional(),
            description: z.string().max(500).nullable().optional(),
            date: z.string().datetime().optional(),
        }),
    }, async ({ transactionId, accountId, categoryId, amount, type, description, date, }) => {
        try {
            if (accountId === undefined &&
                categoryId === undefined &&
                amount === undefined &&
                type === undefined &&
                description === undefined &&
                date === undefined) {
                throw new Error("At least one field must be provided.");
            }
            const user = await getAuthenticatedUser(auth0Sub);
            const existingTransaction = await prisma.transaction.findFirst({
                where: {
                    id: transactionId,
                    userId: user.id,
                },
            });
            if (!existingTransaction) {
                throw new Error("Transaction not found.");
            }
            if (accountId !== undefined) {
                const account = await prisma.account.findFirst({
                    where: {
                        id: accountId,
                        userId: user.id,
                    },
                });
                if (!account) {
                    throw new Error("Account not found.");
                }
            }
            if (categoryId !== undefined && categoryId !== null) {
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
            const transaction = await prisma.transaction.update({
                where: {
                    id: transactionId,
                },
                data: {
                    ...(accountId !== undefined ? { accountId } : {}),
                    ...(categoryId !== undefined ? { categoryId } : {}),
                    ...(amount !== undefined ? { amount: amount.toFixed(2) } : {}),
                    ...(type !== undefined ? { type } : {}),
                    ...(description !== undefined ? { description } : {}),
                    ...(date !== undefined ? { date: new Date(date) } : {}),
                },
                include: {
                    account: {
                        select: {
                            id: true,
                            name: true,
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
                },
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Transaction updated successfully",
                            transaction: {
                                id: transaction.id,
                                amount: transaction.amount.toString(),
                                type: transaction.type,
                                description: transaction.description,
                                date: transaction.date.toISOString(),
                                accountId: transaction.accountId,
                                categoryId: transaction.categoryId,
                                account: transaction.account,
                                category: transaction.category,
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
                            : "Failed to update transaction",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("delete_transaction", {
        description: "Delete a transaction belonging to the authenticated user.",
        inputSchema: z.object({
            transactionId: z.string().min(1),
            confirm: z.boolean(),
        }),
    }, async ({ transactionId, confirm }) => {
        try {
            if (!confirm) {
                throw new Error("Deletion requires explicit confirmation.");
            }
            const user = await getAuthenticatedUser(auth0Sub);
            const transaction = await prisma.transaction.findFirst({
                where: {
                    id: transactionId,
                    userId: user.id,
                },
            });
            if (!transaction) {
                throw new Error("Transaction not found.");
            }
            await prisma.transaction.delete({
                where: {
                    id: transactionId,
                },
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Transaction deleted successfully",
                            transactionId,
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
                            : "Failed to delete transaction",
                    },
                ],
                isError: true,
            };
        }
    });
}
