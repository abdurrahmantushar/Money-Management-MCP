/*
  Warnings:

  - A unique constraint covering the columns `[auth0Sub]` on the table `User` will be added. If there are existing duplicate values, this will fail.

*/
-- AlterTable
ALTER TABLE `User` ADD COLUMN `auth0Sub` VARCHAR(191) NULL;

-- CreateIndex
CREATE UNIQUE INDEX `User_auth0Sub_key` ON `User`(`auth0Sub`);
