-- CreateIndex
CREATE UNIQUE INDEX "escrow_events_tx_hash_event_type_key" ON "escrow_events"("tx_hash", "event_type");
