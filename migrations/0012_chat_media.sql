-- Images, videos and audio in the chat. The files live in R2 (the DESIGNS
-- bucket, under chat/<uuid>/); the message keeps what it needs to show them.
ALTER TABLE chat_messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]'; -- JSON array of ChatAttachment
