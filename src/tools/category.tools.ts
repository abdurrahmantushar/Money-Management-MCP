
import * as z from "zod/v4";
import type { McpServer } from "@modelcontextprotocol/server";
import { prisma } from "../database/prisma.js";
import { getAuthenticatedUser } from "../services/user.service.js";

export function registerCategoryTools(server: McpServer, auth0Sub: string) {
    server.registerTool(
        "create_category",
        {
            description: "Create an income or expense category for the authenticated user.",
            inputSchema: z.object({
                name: z.string().min(1).max(100),
                type: z.enum(["INCOME", "EXPENSE"]),
            }),
        },
        async ({ name, type }) => {
            try {
                const user = await getAuthenticatedUser(auth0Sub);

                const category = await prisma.category.create({
                    data: {
                        name: name.trim(),
                        type,
                        userId: user.id,
                    },
                });

                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify({
                                message: "Category created successfully",
                                category,
                            }),
                        },
                    ],
                };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: error instanceof Error ? error.message : "Failed to create category",
                        },
                    ],
                    isError: true,
                };
            }
        }
    );

    server.registerTool(
        "list_categories",
        {
            description: "List all categories belonging to the authenticated user.",
            inputSchema: z.object({
                type: z.enum(["INCOME", "EXPENSE"]).optional(),
            }),
        },
        async ({ type }) => {
            try {
                const user = await getAuthenticatedUser(auth0Sub);

                const categories = await prisma.category.findMany({
                    where: {
                        userId: user.id,
                        ...(type ? { type } : {}),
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
                                total: categories.length,
                                categories,
                            }),
                        },
                    ],
                };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: error instanceof Error ? error.message : "Failed to retrieve categories",
                        },
                    ],
                    isError: true,
                };
            }
        }
    );

    server.registerTool(
        "update_category",
        {
            description: "Update a category belonging to the authenticated user.",
            inputSchema: z.object({
                categoryId: z.string().min(1),
                name: z.string().min(1).max(100).optional(),
                type: z.enum(["INCOME", "EXPENSE"]).optional(),
            }),
        },
        async ({ categoryId, name, type }) => {
            try {
                if (name === undefined && type === undefined) {
                    throw new Error("At least one field must be provided.");
                }
                const user = await getAuthenticatedUser(auth0Sub);

                const existingCategory = await prisma.category.findFirst({
                    where: {
                        id: categoryId,
                        userId: user.id,
                    },
                });

                if (!existingCategory) {
                    throw new Error("Category not found.");
                }

                const category = await prisma.category.update({
                    where: {
                        id: categoryId,
                    },
                    data: {
                        ...(name !== undefined ? { name: name.trim() } : {}),
                        ...(type !== undefined ? { type } : {}),
                    },
                });

                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify({
                                message: "Category updated successfully",
                                category,
                            }),
                        },
                    ],
                };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: error instanceof Error ? error.message : "Failed to update category",
                        },
                    ],
                    isError: true,
                };
            }
        }
    );

    server.registerTool(
        "delete_category",
        {
            description: "Delete a category belonging to the authenticated user. Existing transactions will keep their records without a category.",
            inputSchema: z.object({
                categoryId: z.string().min(1),
                confirm: z.boolean(),
            }),
        },
        async ({ categoryId, confirm }) => {
            try {
                if (!confirm) {
                    throw new Error("Deletion requires explicit confirmation.");
                }

                const user = await getAuthenticatedUser(auth0Sub);

                const category = await prisma.category.findFirst({
                    where: {
                        id: categoryId,
                        userId: user.id,
                    },
                });

                if (!category) {
                    throw new Error("Category not found.");
                }

                await prisma.category.delete({
                    where: {
                        id: categoryId,
                    },
                });

                return {
                    content: [
                        {
                            type: "text",
                            text: JSON.stringify({
                                message: "Category deleted successfully",
                                categoryId,
                            }),
                        },
                    ],
                };
            } catch (error) {
                return {
                    content: [
                        {
                            type: "text",
                            text: error instanceof Error ? error.message : "Failed to delete category",
                        },
                    ],
                    isError: true,
                };
            }
        }
    );
}
