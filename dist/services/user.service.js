import { prisma } from "../database/prisma.js";
export async function getAuthenticatedUser(auth0Sub) {
    if (auth0Sub.endsWith("@clients")) {
        throw new Error("Machine-to-machine authentication is not supported for financial operations.");
    }
    const user = await prisma.user.findUnique({
        where: {
            auth0Sub,
        },
        select: {
            id: true,
            name: true,
            email: true,
        },
    });
    if (!user) {
        throw new Error("User account not found. Please complete user registration first.");
    }
    return user;
}
export async function registerUser(data) {
    if (data.auth0Sub.endsWith("@clients")) {
        throw new Error("Machine-to-machine registration is not allowed.");
    }
    const user = await prisma.user.upsert({
        where: {
            auth0Sub: data.auth0Sub,
        },
        update: {
            email: data.email,
            name: data.name,
        },
        create: {
            auth0Sub: data.auth0Sub,
            email: data.email,
            name: data.name,
        },
    });
    return user;
}
