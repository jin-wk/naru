-- 역할을 Clerk과 같은 ADMIN, MEMBER 둘로 줄인다. 값을 지우려면 타입을 새로 만들어야 한다.
UPDATE "organization_member" SET "role" = 'ADMIN' WHERE "role" = 'OWNER';
UPDATE "organization_member" SET "role" = 'MEMBER' WHERE "role" = 'VIEWER';

ALTER TYPE "member_role" RENAME TO "member_role_old";
CREATE TYPE "member_role" AS ENUM ('ADMIN', 'MEMBER');
ALTER TABLE "organization_member" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "organization_member" ALTER COLUMN "role" TYPE "member_role" USING ("role"::text::"member_role");
ALTER TABLE "organization_member" ALTER COLUMN "role" SET DEFAULT 'MEMBER';
DROP TYPE "member_role_old";
