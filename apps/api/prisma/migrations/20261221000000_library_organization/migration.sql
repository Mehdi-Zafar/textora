CREATE TYPE "LibraryLabelKind" AS ENUM ('folder', 'tag');

CREATE TABLE "LibraryLabel" (
    "id" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "kind" "LibraryLabelKind" NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    CONSTRAINT "LibraryLabel_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "LibraryLabel_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Document_id_ownerId_key" ON "Document"("id", "ownerId");
CREATE INDEX "Document_ownerId_state_title_id_idx" ON "Document"("ownerId", "state", "title", "id");
CREATE UNIQUE INDEX "LibraryLabel_id_ownerId_kind_key" ON "LibraryLabel"("id", "ownerId", "kind");
CREATE INDEX "LibraryLabel_ownerId_kind_name_idx" ON "LibraryLabel"("ownerId", "kind", "name");
CREATE UNIQUE INDEX "LibraryLabel_owner_kind_lower_name_key" ON "LibraryLabel"("ownerId", "kind", lower("name"));

CREATE TABLE "DocumentLabel" (
    "documentId" UUID NOT NULL,
    "labelId" UUID NOT NULL,
    "ownerId" UUID NOT NULL,
    "kind" "LibraryLabelKind" NOT NULL,
    CONSTRAINT "DocumentLabel_pkey" PRIMARY KEY ("documentId", "labelId"),
    CONSTRAINT "DocumentLabel_documentId_ownerId_fkey" FOREIGN KEY ("documentId", "ownerId") REFERENCES "Document"("id", "ownerId") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DocumentLabel_labelId_ownerId_kind_fkey" FOREIGN KEY ("labelId", "ownerId", "kind") REFERENCES "LibraryLabel"("id", "ownerId", "kind") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "DocumentLabel_labelId_ownerId_kind_idx" ON "DocumentLabel"("labelId", "ownerId", "kind");
CREATE UNIQUE INDEX "DocumentLabel_one_folder_key" ON "DocumentLabel"("documentId") WHERE "kind" = 'folder';
