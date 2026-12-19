BEGIN;
ALTER TABLE "Material" ADD COLUMN "thumbnail" TEXT;
ALTER TABLE "PackageFile" ADD COLUMN "thumbnail" TEXT;
COMMIT;
