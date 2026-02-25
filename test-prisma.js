const { PrismaClient } = require('@prisma/client');
console.log('PrismaClient exists:', !!PrismaClient);
try {
    const prisma = new PrismaClient();
    console.log('PrismaClient instantiated');
} catch (e) {
    console.error('Error instantiating PrismaClient:', e);
}
