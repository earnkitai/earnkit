-- v7.3 Task 6: lock it on yes. The founder may pre-sign the USDC ReceiveWithAuthorization at request time
-- (receiver = the creator's saved wallet, preApprovalExpiry = the reply deadline). The lock is kept here until
-- the yes; nothing goes on chain before it. Shape: { paymentInfo (bigints as strings, payer 0x0), salt,
-- priceCents, feeWaived, feeCents, totalCents, receiver, replyBy, signedAt, signature, payer }.
alter table kit.bookings add column if not exists lock jsonb;
