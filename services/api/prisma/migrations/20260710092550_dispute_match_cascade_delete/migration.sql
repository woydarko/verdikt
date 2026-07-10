-- DropForeignKey
ALTER TABLE "disputes" DROP CONSTRAINT "disputes_match_id_fkey";

-- AddForeignKey
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_match_id_fkey" FOREIGN KEY ("match_id") REFERENCES "matches"("id") ON DELETE CASCADE ON UPDATE CASCADE;
