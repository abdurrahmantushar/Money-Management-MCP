import * as z from "zod/v4";
import { prisma } from "../database/prisma.js";
import { getAuthenticatedUser } from "../services/user.service.js";
import { Prisma } from "../generated/prisma/client.js";
function calculateBalanceTotals(openingBalance, transactions) {
    let totalIncome = new Prisma.Decimal(0);
    let totalExpense = new Prisma.Decimal(0);
    for (const transaction of transactions) {
        const amount = new Prisma.Decimal(transaction.amount);
        if (transaction.type === "INCOME") {
            totalIncome = totalIncome.plus(amount);
        }
        else {
            totalExpense = totalExpense.plus(amount);
        }
    }
    const currentBalance = new Prisma.Decimal(openingBalance)
        .plus(totalIncome)
        .minus(totalExpense);
    return {
        totalIncome,
        totalExpense,
        currentBalance,
        transactionCount: transactions.length,
    };
}
export function registerAccountTools(server, auth0Sub) {
    server.registerTool("create_account", {
        description: "Create a financial account for the authenticated user.",
        inputSchema: z.object({
            name: z.string().min(1).max(100),
            type: z.enum(["CASH", "BANK", "MOBILE_BANKING", "OTHER"]),
            currency: z.string().length(3).default("BDT"),
            openingBalance: z.number().nonnegative().default(0),
        }),
    }, async ({ name, type, currency, openingBalance }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const account = await prisma.account.create({
                data: {
                    name,
                    type,
                    currency,
                    openingBalance: openingBalance.toFixed(2),
                    userId: user.id,
                },
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Account created successfully",
                            account: {
                                id: account.id,
                                name: account.name,
                                type: account.type,
                                currency: account.currency,
                                openingBalance: account.openingBalance.toString(),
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
                            : "Failed to create account",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("list_accounts", {
        description: "List all financial accounts belonging to the authenticated user.",
        inputSchema: z.object({}),
    }, async () => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const accounts = await prisma.account.findMany({
                where: {
                    userId: user.id,
                },
                orderBy: {
                    name: "asc",
                },
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Accounts retrieved successfully",
                            total: accounts.length,
                            accounts: accounts.map((account) => ({
                                id: account.id,
                                name: account.name,
                                type: account.type,
                                currency: account.currency,
                                openingBalance: account.openingBalance.toString(),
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
                            : "Failed to retrieve accounts",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("get_account_balance", {
        description: "Get the current balance of a financial account belonging to the authenticated user.",
        inputSchema: z.object({
            accountId: z.string().min(1),
        }),
    }, async ({ accountId }) => {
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
            const transactions = await prisma.transaction.findMany({
                where: {
                    userId: user.id,
                    accountId,
                },
                select: {
                    amount: true,
                    type: true,
                },
            });
            const totals = calculateBalanceTotals(account.openingBalance, transactions);
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            account: {
                                id: account.id,
                                name: account.name,
                                type: account.type,
                                currency: account.currency,
                                openingBalance: account.openingBalance.toFixed(2),
                                totalIncome: totals.totalIncome.toFixed(2),
                                totalExpense: totals.totalExpense.toFixed(2),
                                currentBalance: totals.currentBalance.toFixed(2),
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
                            : "Failed to retrieve account balance",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("get_all_account_balances", {
        description: "Get current balances for all financial accounts belonging to the authenticated user.",
        inputSchema: z.object({}),
    }, async () => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const accounts = await prisma.account.findMany({
                where: {
                    userId: user.id,
                },
                orderBy: {
                    name: "asc",
                },
            });
            const transactions = accounts.length === 0
                ? []
                : await prisma.transaction.findMany({
                    where: {
                        userId: user.id,
                        accountId: {
                            in: accounts.map((account) => account.id),
                        },
                    },
                    select: {
                        accountId: true,
                        amount: true,
                        type: true,
                    },
                });
            const transactionsByAccount = new Map();
            for (const transaction of transactions) {
                const accountTransactions = transactionsByAccount.get(transaction.accountId) ?? [];
                accountTransactions.push({
                    amount: transaction.amount,
                    type: transaction.type,
                });
                transactionsByAccount.set(transaction.accountId, accountTransactions);
            }
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Account balances retrieved successfully",
                            total: accounts.length,
                            accounts: accounts.map((account) => {
                                const totals = calculateBalanceTotals(account.openingBalance, transactionsByAccount.get(account.id) ?? []);
                                return {
                                    id: account.id,
                                    name: account.name,
                                    type: account.type,
                                    currency: account.currency,
                                    openingBalance: account.openingBalance.toFixed(2),
                                    totalIncome: totals.totalIncome.toFixed(2),
                                    totalExpense: totals.totalExpense.toFixed(2),
                                    currentBalance: totals.currentBalance.toFixed(2),
                                };
                            }),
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
                            : "Failed to retrieve account balances",
                    },
                ],
                isError: true,
            };
        }
    });
    server.registerTool("get_account_summary", {
        description: "Get a balance summary for a financial account belonging to the authenticated user.",
        inputSchema: z.object({
            accountId: z.string().min(1),
        }),
    }, async ({ accountId }) => {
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
            const transactions = await prisma.transaction.findMany({
                where: {
                    userId: user.id,
                    accountId,
                },
                select: {
                    amount: true,
                    type: true,
                },
            });
            const totals = calculateBalanceTotals(account.openingBalance, transactions);
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            account: {
                                id: account.id,
                                name: account.name,
                                type: account.type,
                                currency: account.currency,
                                openingBalance: account.openingBalance.toFixed(2),
                                totalIncome: totals.totalIncome.toFixed(2),
                                totalExpense: totals.totalExpense.toFixed(2),
                                currentBalance: totals.currentBalance.toFixed(2),
                                transactionCount: totals.transactionCount,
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
                            : "Failed to retrieve account summary",
                    },
                ],
                isError: true,
            };
        }
    });
}
