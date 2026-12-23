-- CreateEnum
CREATE TYPE "EmailTokenType" AS ENUM ('verify', 'reset');

-- CreateEnum
CREATE TYPE "Locale" AS ENUM ('uk', 'pl', 'en');

-- CreateEnum
CREATE TYPE "Currency" AS ENUM ('UAH', 'PLN', 'EUR', 'USD');

-- CreateEnum
CREATE TYPE "PriceInterval" AS ENUM ('once', 'month', 'year');

-- CreateEnum
CREATE TYPE "SubscriptionStatus" AS ENUM ('incomplete', 'trialing', 'active', 'scheduled_cancel', 'past_due', 'unpaid', 'paused', 'canceled', 'expired');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('pending', 'paid', 'failed', 'refunded', 'disputed');

-- CreateEnum
CREATE TYPE "FilePurpose" AS ENUM ('studio_logo', 'site_photo', 'ai_image', 'og_image', 'vendor_contract', 'export', 'hall_background');

-- CreateEnum
CREATE TYPE "ExportKind" AS ENUM ('floor_plan', 'seating_list', 'table_cards', 'place_cards', 'kitchen_summary', 'print_package', 'timeline', 'guests_csv', 'guests_xlsx', 'kitchen_csv', 'wedding_data', 'account_data');

-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('queued', 'running', 'done', 'failed');

-- CreateEnum
CREATE TYPE "AiKind" AS ENUM ('design', 'image');

-- CreateEnum
CREATE TYPE "AiStatus" AS ENUM ('reserved', 'done', 'failed');

-- CreateEnum
CREATE TYPE "AgeGroup" AS ENUM ('adult', 'infant', 'child', 'teen');

-- CreateEnum
CREATE TYPE "GuestSide" AS ENUM ('partner1', 'partner2', 'both');

-- CreateEnum
CREATE TYPE "RsvpStatus" AS ENUM ('pending', 'attending', 'declined');

-- CreateEnum
CREATE TYPE "ActorType" AS ENUM ('user', 'guest', 'system');

-- CreateEnum
CREATE TYPE "ConsentSource" AS ENUM ('guest', 'couple');

-- CreateEnum
CREATE TYPE "DishKind" AS ENUM ('meat', 'fish', 'vegetarian', 'vegan', 'other');

-- CreateEnum
CREATE TYPE "DeliveryChannel" AS ENUM ('telegram', 'whatsapp', 'viber', 'copy', 'share', 'email');

-- CreateEnum
CREATE TYPE "DeliveryPurpose" AS ENUM ('invitation', 'reminder');

-- CreateEnum
CREATE TYPE "DeliveryStatus" AS ENUM ('marked', 'queued', 'sent', 'failed');

-- CreateEnum
CREATE TYPE "VendorPaymentStatus" AS ENUM ('planned', 'paid', 'cancelled');

-- CreateEnum
CREATE TYPE "ElementType" AS ENUM ('round', 'rect', 'banquet', 't', 'u', 'stage', 'dance_floor', 'bar', 'column', 'label');

-- CreateEnum
CREATE TYPE "SeatingRuleType" AS ENUM ('apart', 'together');

-- CreateEnum
CREATE TYPE "PlanVersionReason" AS ENUM ('manual', 'export', 'before_restore');

-- CreateEnum
CREATE TYPE "StudioRole" AS ENUM ('owner', 'member');

-- CreateEnum
CREATE TYPE "TeamInviteKind" AS ENUM ('studio_member', 'couple', 'helper', 'studio_link');

-- CreateEnum
CREATE TYPE "NotificationStatus" AS ENUM ('pending', 'sent');

-- CreateEnum
CREATE TYPE "DeletionKind" AS ENUM ('account', 'wedding', 'retention', 'studio', 'guest', 'dietary_withdrawal');

-- CreateEnum
CREATE TYPE "WeddingRole" AS ENUM ('couple', 'helper');

-- CreateEnum
CREATE TYPE "EventKind" AS ENUM ('ceremony', 'banquet', 'afterparty', 'second_day', 'other');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "locale" "Locale" NOT NULL DEFAULT 'uk',
    "emailVerifiedAt" TIMESTAMPTZ(3),
    "termsVersion" TEXT,
    "termsAcceptedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EmailToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" "EmailTokenType" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "usedAt" TIMESTAMPTZ(3),

    CONSTRAINT "EmailToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Plan" (
    "key" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "limits" JSONB NOT NULL,
    "features" JSONB NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Plan_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "PlanPrice" (
    "id" TEXT NOT NULL,
    "planKey" TEXT NOT NULL,
    "currency" "Currency" NOT NULL,
    "interval" "PriceInterval" NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "providerProductId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "PlanPrice_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioSubscription" (
    "id" TEXT NOT NULL,
    "studioId" TEXT NOT NULL,
    "planKey" TEXT NOT NULL,
    "interval" "PriceInterval" NOT NULL,
    "currency" "Currency" NOT NULL,
    "status" "SubscriptionStatus" NOT NULL,
    "provider" TEXT NOT NULL,
    "providerSubscriptionId" TEXT NOT NULL,
    "providerCustomerId" TEXT,
    "currentPeriodStart" TIMESTAMPTZ(3),
    "currentPeriodEnd" TIMESTAMPTZ(3),
    "canceledAt" TIMESTAMPTZ(3),
    "lastProviderEventAt" TIMESTAMPTZ(3),
    "reconciledAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "StudioSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT,
    "studioId" TEXT,
    "userId" TEXT,
    "planKey" TEXT NOT NULL,
    "interval" "PriceInterval" NOT NULL,
    "currency" "Currency" NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'pending',
    "provider" TEXT NOT NULL,
    "providerProductId" TEXT,
    "requestId" TEXT NOT NULL,
    "providerCheckoutId" TEXT,
    "providerPaymentId" TEXT,
    "paidAt" TIMESTAMPTZ(3),
    "refundedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookEvent" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" TIMESTAMPTZ(3) NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processedAt" TIMESTAMPTZ(3),

    CONSTRAINT "WebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WeddingSite" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "templateKey" TEXT NOT NULL,
    "tokens" JSONB NOT NULL DEFAULT '{}',
    "content" JSONB NOT NULL DEFAULT '{}',
    "media" JSONB NOT NULL DEFAULT '{}',
    "gift" JSONB,
    "photoAlbumUrl" TEXT,
    "envelopeEnabled" BOOLEAN NOT NULL DEFAULT true,
    "ogImageFileId" TEXT,
    "publishedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "WeddingSite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StoredFile" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT,
    "studioId" TEXT,
    "ownerUserId" TEXT,
    "purpose" "FilePurpose" NOT NULL,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "originalName" TEXT,
    "containsSensitive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3),
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "StoredFile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExportJob" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT,
    "eventId" TEXT,
    "kind" "ExportKind" NOT NULL,
    "params" JSONB NOT NULL DEFAULT '{}',
    "status" "JobStatus" NOT NULL DEFAULT 'queued',
    "errorCode" TEXT,
    "fileId" TEXT,
    "containsSensitive" BOOLEAN NOT NULL DEFAULT false,
    "requestedByUserId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMPTZ(3),
    "finishedAt" TIMESTAMPTZ(3),
    "expiresAt" TIMESTAMPTZ(3),

    CONSTRAINT "ExportJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiGeneration" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "userId" TEXT,
    "kind" "AiKind" NOT NULL,
    "status" "AiStatus" NOT NULL DEFAULT 'reserved',
    "inputHash" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "output" JSONB,
    "fileId" TEXT,
    "provider" TEXT NOT NULL,
    "model" TEXT,
    "costMicroUsd" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMPTZ(3),

    CONSTRAINT "AiGeneration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Household" (
    "id" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "preferredLocale" "Locale",
    "phoneE164" TEXT,
    "email" TEXT,
    "note" TEXT,
    "plusOnesAllowed" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMPTZ(3),
    "firstOpenedAt" TIMESTAMPTZ(3),
    "lastOpenedAt" TIMESTAMPTZ(3),
    "respondedAt" TIMESTAMPTZ(3),
    "emailOptOutAt" TIMESTAMPTZ(3),
    "splitFromId" TEXT,
    "mergedIntoId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Household_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HouseholdEventInvite" (
    "id" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HouseholdEventInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Guest" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "firstName" TEXT NOT NULL,
    "lastName" TEXT NOT NULL DEFAULT '',
    "ageGroup" "AgeGroup" NOT NULL DEFAULT 'adult',
    "side" "GuestSide",
    "groupName" TEXT,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "isPlusOne" BOOLEAN NOT NULL DEFAULT false,
    "needsTransfer" BOOLEAN NOT NULL DEFAULT false,
    "needsLodging" BOOLEAN NOT NULL DEFAULT false,
    "logisticsNote" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "Guest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InviteToken" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "InviteToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GuestSession" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "inviteTokenId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "GuestSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EventResponse" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "status" "RsvpStatus" NOT NULL DEFAULT 'pending',
    "menuOptionId" TEXT,
    "source" "ActorType" NOT NULL DEFAULT 'guest',
    "updatedByUserId" TEXT,
    "respondedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "EventResponse_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ResponseRevision" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "weddingId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "actorType" "ActorType" NOT NULL,
    "actorUserId" TEXT,
    "changes" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResponseRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RsvpSubmission" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RsvpSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DietaryNote" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "text" TEXT,
    "consentAt" TIMESTAMPTZ(3),
    "consentVersion" TEXT,
    "consentSource" "ConsentSource",
    "consentByUserId" TEXT,
    "consentLocale" "Locale",
    "withdrawnAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "DietaryNote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HouseholdMessage" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "readAt" TIMESTAMPTZ(3),

    CONSTRAINT "HouseholdMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MenuOption" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "label" JSONB NOT NULL,
    "description" JSONB,
    "kind" "DishKind" NOT NULL DEFAULT 'other',
    "isChildMenu" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "MenuOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeliveryLog" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "householdId" TEXT NOT NULL,
    "inviteTokenId" TEXT,
    "channel" "DeliveryChannel" NOT NULL,
    "purpose" "DeliveryPurpose" NOT NULL DEFAULT 'invitation',
    "status" "DeliveryStatus" NOT NULL,
    "locale" "Locale",
    "actorUserId" TEXT,
    "errorCode" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetCategory" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BudgetCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BudgetItem" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "vendorId" TEXT,
    "title" TEXT NOT NULL,
    "plannedMinor" INTEGER NOT NULL DEFAULT 0,
    "actualMinor" INTEGER,
    "note" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "BudgetItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Vendor" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "service" TEXT,
    "contactName" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "website" TEXT,
    "note" TEXT,
    "totalMinor" INTEGER,
    "contractFileId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Vendor_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VendorPayment" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "vendorId" TEXT NOT NULL,
    "amountMinor" INTEGER NOT NULL,
    "dueDate" DATE NOT NULL,
    "paidOn" DATE,
    "status" "VendorPaymentStatus" NOT NULL DEFAULT 'planned',
    "note" TEXT,
    "contractFileId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "VendorPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimelineItem" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "dayOffset" INTEGER NOT NULL DEFAULT 0,
    "durationMin" INTEGER,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "responsible" TEXT,
    "location" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "TimelineItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TimelineShare" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "eventId" TEXT,
    "label" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "keyVersion" INTEGER NOT NULL,
    "generation" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "TimelineShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FloorPlan" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "widthCm" INTEGER NOT NULL,
    "heightCm" INTEGER NOT NULL,
    "gridCm" INTEGER NOT NULL DEFAULT 20,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "settingsRevision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "FloorPlan_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FloorElement" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "type" "ElementType" NOT NULL,
    "x" DOUBLE PRECISION NOT NULL,
    "y" DOUBLE PRECISION NOT NULL,
    "rotation" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "w" DOUBLE PRECISION NOT NULL,
    "h" DOUBLE PRECISION NOT NULL,
    "shapeParams" JSONB NOT NULL DEFAULT '{}',
    "seatCount" INTEGER NOT NULL DEFAULT 0,
    "tableLabel" TEXT,
    "text" TEXT,
    "locked" BOOLEAN NOT NULL DEFAULT false,
    "zIndex" INTEGER NOT NULL DEFAULT 0,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "FloorElement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeatAssignment" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "guestId" TEXT NOT NULL,
    "elementId" TEXT,
    "seatIndex" INTEGER,
    "displacedFromElementId" TEXT,
    "displacedFromSeatIndex" INTEGER,
    "displacedFromLabel" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "SeatAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeatingRule" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "type" "SeatingRuleType" NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "SeatingRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SeatingRuleMember" (
    "id" TEXT NOT NULL,
    "ruleId" TEXT NOT NULL,
    "guestId" TEXT,
    "householdId" TEXT,

    CONSTRAINT "SeatingRuleMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FloorPlanVersion" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "planId" TEXT NOT NULL,
    "name" TEXT,
    "reason" "PlanVersionReason" NOT NULL,
    "revision" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FloorPlanVersion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Studio" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "isVenue" BOOLEAN NOT NULL DEFAULT false,
    "subdomain" TEXT,
    "accentColor" TEXT,
    "logoFileId" TEXT,
    "contactEmail" TEXT,
    "contactPhone" TEXT,
    "website" TEXT,
    "locale" "Locale" NOT NULL DEFAULT 'uk',
    "dpaVersion" TEXT,
    "dpaAcceptedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Studio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StudioMember" (
    "id" TEXT NOT NULL,
    "studioId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "StudioRole" NOT NULL,
    "lastDigestAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StudioMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HallTemplate" (
    "id" TEXT NOT NULL,
    "studioId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "widthCm" INTEGER NOT NULL,
    "heightCm" INTEGER NOT NULL,
    "gridCm" INTEGER NOT NULL DEFAULT 20,
    "elements" JSONB NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    "deletedAt" TIMESTAMPTZ(3),

    CONSTRAINT "HallTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TeamInvite" (
    "id" TEXT NOT NULL,
    "kind" "TeamInviteKind" NOT NULL,
    "email" TEXT NOT NULL,
    "studioId" TEXT,
    "weddingId" TEXT,
    "sections" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "tokenHash" TEXT NOT NULL,
    "invitedByUserId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "acceptedAt" TIMESTAMPTZ(3),
    "acceptedByUserId" TEXT,
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "TeamInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationPreference" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "NotificationLog" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" "NotificationStatus" NOT NULL DEFAULT 'pending',
    "leaseUntil" TIMESTAMPTZ(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "weddingId" TEXT,
    "providerMessageId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sentAt" TIMESTAMPTZ(3),

    CONSTRAINT "NotificationLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActivityLog" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT,
    "studioId" TEXT,
    "actorType" "ActorType" NOT NULL,
    "actorUserId" TEXT,
    "actorLabel" TEXT,
    "action" TEXT NOT NULL,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT,
    "meta" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ActivityLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeletionRequest" (
    "id" TEXT NOT NULL,
    "kind" "DeletionKind" NOT NULL,
    "userId" TEXT,
    "weddingId" TEXT,
    "studioId" TEXT,
    "guestId" TEXT,
    "requestedByUserId" TEXT,
    "requestedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "executeAt" TIMESTAMPTZ(3) NOT NULL,
    "cancelledAt" TIMESTAMPTZ(3),
    "executedAt" TIMESTAMPTZ(3),

    CONSTRAINT "DeletionRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Wedding" (
    "id" TEXT NOT NULL,
    "publicId" TEXT NOT NULL,
    "partner1Name" TEXT NOT NULL,
    "partner2Name" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "city" TEXT NOT NULL,
    "timezone" TEXT NOT NULL,
    "currency" "Currency" NOT NULL,
    "locales" "Locale"[],
    "defaultLocale" "Locale" NOT NULL,
    "rsvpDeadline" DATE,
    "rsvpDeadlineSetAt" TIMESTAMPTZ(3),
    "finderSlug" TEXT NOT NULL,
    "finderEnabled" BOOLEAN NOT NULL DEFAULT true,
    "finderDaysBefore" INTEGER NOT NULL DEFAULT 1,
    "finderDaysAfter" INTEGER NOT NULL DEFAULT 2,
    "onboardedAt" TIMESTAMPTZ(3),
    "retentionNoticeAt" TIMESTAMPTZ(3),
    "purgedAt" TIMESTAMPTZ(3),
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Wedding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WeddingMember" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "role" "WeddingRole" NOT NULL,
    "sections" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "feedSeenAt" TIMESTAMPTZ(3),
    "lastDigestAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WeddingMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WeddingStudioLink" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "studioId" TEXT,
    "linkedByUserId" TEXT,
    "linkedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "unlinkedAt" TIMESTAMPTZ(3),
    "unlinkedByUserId" TEXT,
    "fullProvidedAt" TIMESTAMPTZ(3),
    "fullAccessAtUnlink" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "WeddingStudioLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Event" (
    "id" TEXT NOT NULL,
    "weddingId" TEXT NOT NULL,
    "kind" "EventKind" NOT NULL,
    "title" JSONB,
    "date" DATE NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT,
    "venueName" TEXT,
    "address" TEXT,
    "mapUrl" TEXT,
    "latitude" DOUBLE PRECISION,
    "longitude" DOUBLE PRECISION,
    "dressCode" JSONB,
    "description" JSONB,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Session_expiresAt_idx" ON "Session"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailToken_tokenHash_key" ON "EmailToken"("tokenHash");

-- CreateIndex
CREATE INDEX "EmailToken_userId_type_idx" ON "EmailToken"("userId", "type");

-- CreateIndex
CREATE UNIQUE INDEX "PlanPrice_planKey_currency_interval_key" ON "PlanPrice"("planKey", "currency", "interval");

-- CreateIndex
CREATE INDEX "StudioSubscription_studioId_idx" ON "StudioSubscription"("studioId");

-- CreateIndex
CREATE UNIQUE INDEX "StudioSubscription_provider_providerSubscriptionId_key" ON "StudioSubscription"("provider", "providerSubscriptionId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_requestId_key" ON "Payment"("requestId");

-- CreateIndex
CREATE INDEX "Payment_weddingId_status_idx" ON "Payment"("weddingId", "status");

-- CreateIndex
CREATE INDEX "Payment_studioId_idx" ON "Payment"("studioId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_provider_providerCheckoutId_key" ON "Payment"("provider", "providerCheckoutId");

-- CreateIndex
CREATE INDEX "WebhookEvent_processedAt_idx" ON "WebhookEvent"("processedAt");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookEvent_provider_eventId_key" ON "WebhookEvent"("provider", "eventId");

-- CreateIndex
CREATE UNIQUE INDEX "WeddingSite_weddingId_key" ON "WeddingSite"("weddingId");

-- CreateIndex
CREATE UNIQUE INDEX "StoredFile_storageKey_key" ON "StoredFile"("storageKey");

-- CreateIndex
CREATE INDEX "StoredFile_weddingId_purpose_idx" ON "StoredFile"("weddingId", "purpose");

-- CreateIndex
CREATE INDEX "StoredFile_studioId_idx" ON "StoredFile"("studioId");

-- CreateIndex
CREATE INDEX "StoredFile_expiresAt_idx" ON "StoredFile"("expiresAt");

-- CreateIndex
CREATE INDEX "ExportJob_weddingId_createdAt_idx" ON "ExportJob"("weddingId", "createdAt");

-- CreateIndex
CREATE INDEX "ExportJob_requestedByUserId_idx" ON "ExportJob"("requestedByUserId");

-- CreateIndex
CREATE INDEX "AiGeneration_weddingId_status_idx" ON "AiGeneration"("weddingId", "status");

-- CreateIndex
CREATE INDEX "AiGeneration_weddingId_inputHash_idx" ON "AiGeneration"("weddingId", "inputHash");

-- CreateIndex
CREATE UNIQUE INDEX "Household_publicId_key" ON "Household"("publicId");

-- CreateIndex
CREATE INDEX "Household_weddingId_deletedAt_idx" ON "Household"("weddingId", "deletedAt");

-- CreateIndex
CREATE INDEX "HouseholdEventInvite_eventId_idx" ON "HouseholdEventInvite"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "HouseholdEventInvite_householdId_eventId_key" ON "HouseholdEventInvite"("householdId", "eventId");

-- CreateIndex
CREATE INDEX "Guest_weddingId_deletedAt_idx" ON "Guest"("weddingId", "deletedAt");

-- CreateIndex
CREATE INDEX "Guest_householdId_idx" ON "Guest"("householdId");

-- CreateIndex
CREATE UNIQUE INDEX "InviteToken_tokenHash_key" ON "InviteToken"("tokenHash");

-- CreateIndex
CREATE INDEX "InviteToken_householdId_idx" ON "InviteToken"("householdId");

-- CreateIndex
CREATE INDEX "InviteToken_weddingId_idx" ON "InviteToken"("weddingId");

-- CreateIndex
CREATE UNIQUE INDEX "GuestSession_tokenHash_key" ON "GuestSession"("tokenHash");

-- CreateIndex
CREATE INDEX "GuestSession_inviteTokenId_idx" ON "GuestSession"("inviteTokenId");

-- CreateIndex
CREATE INDEX "GuestSession_expiresAt_idx" ON "GuestSession"("expiresAt");

-- CreateIndex
CREATE INDEX "EventResponse_weddingId_eventId_status_idx" ON "EventResponse"("weddingId", "eventId", "status");

-- CreateIndex
CREATE INDEX "EventResponse_guestId_idx" ON "EventResponse"("guestId");

-- CreateIndex
CREATE UNIQUE INDEX "EventResponse_eventId_guestId_key" ON "EventResponse"("eventId", "guestId");

-- CreateIndex
CREATE UNIQUE INDEX "ResponseRevision_seq_key" ON "ResponseRevision"("seq");

-- CreateIndex
CREATE INDEX "ResponseRevision_weddingId_seq_idx" ON "ResponseRevision"("weddingId", "seq");

-- CreateIndex
CREATE INDEX "ResponseRevision_householdId_idx" ON "ResponseRevision"("householdId");

-- CreateIndex
CREATE UNIQUE INDEX "RsvpSubmission_householdId_idempotencyKey_key" ON "RsvpSubmission"("householdId", "idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "DietaryNote_guestId_key" ON "DietaryNote"("guestId");

-- CreateIndex
CREATE INDEX "DietaryNote_weddingId_idx" ON "DietaryNote"("weddingId");

-- CreateIndex
CREATE INDEX "HouseholdMessage_weddingId_createdAt_idx" ON "HouseholdMessage"("weddingId", "createdAt");

-- CreateIndex
CREATE INDEX "HouseholdMessage_householdId_idx" ON "HouseholdMessage"("householdId");

-- CreateIndex
CREATE INDEX "MenuOption_eventId_sortOrder_idx" ON "MenuOption"("eventId", "sortOrder");

-- CreateIndex
CREATE INDEX "DeliveryLog_weddingId_createdAt_idx" ON "DeliveryLog"("weddingId", "createdAt");

-- CreateIndex
CREATE INDEX "DeliveryLog_householdId_idx" ON "DeliveryLog"("householdId");

-- CreateIndex
CREATE INDEX "BudgetCategory_weddingId_sortOrder_idx" ON "BudgetCategory"("weddingId", "sortOrder");

-- CreateIndex
CREATE INDEX "BudgetItem_weddingId_idx" ON "BudgetItem"("weddingId");

-- CreateIndex
CREATE INDEX "BudgetItem_categoryId_sortOrder_idx" ON "BudgetItem"("categoryId", "sortOrder");

-- CreateIndex
CREATE INDEX "Vendor_weddingId_idx" ON "Vendor"("weddingId");

-- CreateIndex
CREATE INDEX "VendorPayment_weddingId_status_dueDate_idx" ON "VendorPayment"("weddingId", "status", "dueDate");

-- CreateIndex
CREATE INDEX "VendorPayment_vendorId_idx" ON "VendorPayment"("vendorId");

-- CreateIndex
CREATE INDEX "TimelineItem_eventId_dayOffset_startTime_idx" ON "TimelineItem"("eventId", "dayOffset", "startTime");

-- CreateIndex
CREATE INDEX "TimelineItem_weddingId_idx" ON "TimelineItem"("weddingId");

-- CreateIndex
CREATE UNIQUE INDEX "TimelineShare_tokenHash_key" ON "TimelineShare"("tokenHash");

-- CreateIndex
CREATE INDEX "TimelineShare_weddingId_idx" ON "TimelineShare"("weddingId");

-- CreateIndex
CREATE UNIQUE INDEX "FloorPlan_eventId_key" ON "FloorPlan"("eventId");

-- CreateIndex
CREATE INDEX "FloorPlan_weddingId_idx" ON "FloorPlan"("weddingId");

-- CreateIndex
CREATE INDEX "FloorElement_planId_revision_idx" ON "FloorElement"("planId", "revision");

-- CreateIndex
CREATE INDEX "FloorElement_weddingId_idx" ON "FloorElement"("weddingId");

-- CreateIndex
CREATE INDEX "SeatAssignment_eventId_revision_idx" ON "SeatAssignment"("eventId", "revision");

-- CreateIndex
CREATE INDEX "SeatAssignment_elementId_idx" ON "SeatAssignment"("elementId");

-- CreateIndex
CREATE INDEX "SeatAssignment_guestId_idx" ON "SeatAssignment"("guestId");

-- CreateIndex
CREATE UNIQUE INDEX "SeatAssignment_eventId_guestId_key" ON "SeatAssignment"("eventId", "guestId");

-- CreateIndex
CREATE UNIQUE INDEX "SeatAssignment_eventId_elementId_seatIndex_key" ON "SeatAssignment"("eventId", "elementId", "seatIndex");

-- CreateIndex
CREATE INDEX "SeatingRule_eventId_revision_idx" ON "SeatingRule"("eventId", "revision");

-- CreateIndex
CREATE INDEX "SeatingRule_weddingId_idx" ON "SeatingRule"("weddingId");

-- CreateIndex
CREATE INDEX "SeatingRuleMember_guestId_idx" ON "SeatingRuleMember"("guestId");

-- CreateIndex
CREATE INDEX "SeatingRuleMember_householdId_idx" ON "SeatingRuleMember"("householdId");

-- CreateIndex
CREATE UNIQUE INDEX "SeatingRuleMember_ruleId_guestId_key" ON "SeatingRuleMember"("ruleId", "guestId");

-- CreateIndex
CREATE UNIQUE INDEX "SeatingRuleMember_ruleId_householdId_key" ON "SeatingRuleMember"("ruleId", "householdId");

-- CreateIndex
CREATE INDEX "FloorPlanVersion_planId_createdAt_idx" ON "FloorPlanVersion"("planId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Studio_subdomain_key" ON "Studio"("subdomain");

-- CreateIndex
CREATE INDEX "StudioMember_userId_idx" ON "StudioMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "StudioMember_studioId_userId_key" ON "StudioMember"("studioId", "userId");

-- CreateIndex
CREATE INDEX "HallTemplate_studioId_idx" ON "HallTemplate"("studioId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamInvite_tokenHash_key" ON "TeamInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "TeamInvite_weddingId_idx" ON "TeamInvite"("weddingId");

-- CreateIndex
CREATE INDEX "TeamInvite_studioId_idx" ON "TeamInvite"("studioId");

-- CreateIndex
CREATE INDEX "TeamInvite_email_idx" ON "TeamInvite"("email");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationPreference_userId_category_key" ON "NotificationPreference"("userId", "category");

-- CreateIndex
CREATE UNIQUE INDEX "NotificationLog_key_key" ON "NotificationLog"("key");

-- CreateIndex
CREATE INDEX "NotificationLog_weddingId_kind_idx" ON "NotificationLog"("weddingId", "kind");

-- CreateIndex
CREATE INDEX "NotificationLog_status_leaseUntil_idx" ON "NotificationLog"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "ActivityLog_weddingId_createdAt_idx" ON "ActivityLog"("weddingId", "createdAt");

-- CreateIndex
CREATE INDEX "ActivityLog_studioId_createdAt_idx" ON "ActivityLog"("studioId", "createdAt");

-- CreateIndex
CREATE INDEX "ActivityLog_entityType_entityId_idx" ON "ActivityLog"("entityType", "entityId");

-- CreateIndex
CREATE INDEX "DeletionRequest_executeAt_idx" ON "DeletionRequest"("executeAt");

-- CreateIndex
CREATE INDEX "DeletionRequest_userId_idx" ON "DeletionRequest"("userId");

-- CreateIndex
CREATE INDEX "DeletionRequest_weddingId_idx" ON "DeletionRequest"("weddingId");

-- CreateIndex
CREATE UNIQUE INDEX "Wedding_publicId_key" ON "Wedding"("publicId");

-- CreateIndex
CREATE UNIQUE INDEX "Wedding_finderSlug_key" ON "Wedding"("finderSlug");

-- CreateIndex
CREATE INDEX "Wedding_date_idx" ON "Wedding"("date");

-- CreateIndex
CREATE INDEX "WeddingMember_userId_idx" ON "WeddingMember"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WeddingMember_weddingId_userId_key" ON "WeddingMember"("weddingId", "userId");

-- CreateIndex
CREATE INDEX "WeddingStudioLink_weddingId_idx" ON "WeddingStudioLink"("weddingId");

-- CreateIndex
CREATE INDEX "WeddingStudioLink_studioId_unlinkedAt_idx" ON "WeddingStudioLink"("studioId", "unlinkedAt");

-- CreateIndex
CREATE INDEX "Event_weddingId_sortOrder_idx" ON "Event"("weddingId", "sortOrder");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EmailToken" ADD CONSTRAINT "EmailToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PlanPrice" ADD CONSTRAINT "PlanPrice_planKey_fkey" FOREIGN KEY ("planKey") REFERENCES "Plan"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioSubscription" ADD CONSTRAINT "StudioSubscription_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeddingSite" ADD CONSTRAINT "WeddingSite_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeddingSite" ADD CONSTRAINT "WeddingSite_ogImageFileId_fkey" FOREIGN KEY ("ogImageFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StoredFile" ADD CONSTRAINT "StoredFile_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExportJob" ADD CONSTRAINT "ExportJob_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExportJob" ADD CONSTRAINT "ExportJob_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExportJob" ADD CONSTRAINT "ExportJob_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiGeneration" ADD CONSTRAINT "AiGeneration_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiGeneration" ADD CONSTRAINT "AiGeneration_fileId_fkey" FOREIGN KEY ("fileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Household" ADD CONSTRAINT "Household_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdEventInvite" ADD CONSTRAINT "HouseholdEventInvite_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdEventInvite" ADD CONSTRAINT "HouseholdEventInvite_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Guest" ADD CONSTRAINT "Guest_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Guest" ADD CONSTRAINT "Guest_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteToken" ADD CONSTRAINT "InviteToken_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InviteToken" ADD CONSTRAINT "InviteToken_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuestSession" ADD CONSTRAINT "GuestSession_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GuestSession" ADD CONSTRAINT "GuestSession_inviteTokenId_fkey" FOREIGN KEY ("inviteTokenId") REFERENCES "InviteToken"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventResponse" ADD CONSTRAINT "EventResponse_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventResponse" ADD CONSTRAINT "EventResponse_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventResponse" ADD CONSTRAINT "EventResponse_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "Guest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EventResponse" ADD CONSTRAINT "EventResponse_menuOptionId_fkey" FOREIGN KEY ("menuOptionId") REFERENCES "MenuOption"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResponseRevision" ADD CONSTRAINT "ResponseRevision_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResponseRevision" ADD CONSTRAINT "ResponseRevision_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RsvpSubmission" ADD CONSTRAINT "RsvpSubmission_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RsvpSubmission" ADD CONSTRAINT "RsvpSubmission_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DietaryNote" ADD CONSTRAINT "DietaryNote_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DietaryNote" ADD CONSTRAINT "DietaryNote_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "Guest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdMessage" ADD CONSTRAINT "HouseholdMessage_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HouseholdMessage" ADD CONSTRAINT "HouseholdMessage_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MenuOption" ADD CONSTRAINT "MenuOption_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MenuOption" ADD CONSTRAINT "MenuOption_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLog" ADD CONSTRAINT "DeliveryLog_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLog" ADD CONSTRAINT "DeliveryLog_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeliveryLog" ADD CONSTRAINT "DeliveryLog_inviteTokenId_fkey" FOREIGN KEY ("inviteTokenId") REFERENCES "InviteToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetCategory" ADD CONSTRAINT "BudgetCategory_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetItem" ADD CONSTRAINT "BudgetItem_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetItem" ADD CONSTRAINT "BudgetItem_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "BudgetCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BudgetItem" ADD CONSTRAINT "BudgetItem_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_contractFileId_fkey" FOREIGN KEY ("contractFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorPayment" ADD CONSTRAINT "VendorPayment_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorPayment" ADD CONSTRAINT "VendorPayment_vendorId_fkey" FOREIGN KEY ("vendorId") REFERENCES "Vendor"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VendorPayment" ADD CONSTRAINT "VendorPayment_contractFileId_fkey" FOREIGN KEY ("contractFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimelineItem" ADD CONSTRAINT "TimelineItem_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimelineItem" ADD CONSTRAINT "TimelineItem_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimelineShare" ADD CONSTRAINT "TimelineShare_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TimelineShare" ADD CONSTRAINT "TimelineShare_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorPlan" ADD CONSTRAINT "FloorPlan_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorPlan" ADD CONSTRAINT "FloorPlan_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorElement" ADD CONSTRAINT "FloorElement_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorElement" ADD CONSTRAINT "FloorElement_planId_fkey" FOREIGN KEY ("planId") REFERENCES "FloorPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatAssignment" ADD CONSTRAINT "SeatAssignment_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatAssignment" ADD CONSTRAINT "SeatAssignment_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatAssignment" ADD CONSTRAINT "SeatAssignment_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "Guest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatAssignment" ADD CONSTRAINT "SeatAssignment_elementId_fkey" FOREIGN KEY ("elementId") REFERENCES "FloorElement"("id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatingRule" ADD CONSTRAINT "SeatingRule_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatingRule" ADD CONSTRAINT "SeatingRule_eventId_fkey" FOREIGN KEY ("eventId") REFERENCES "Event"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatingRuleMember" ADD CONSTRAINT "SeatingRuleMember_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "SeatingRule"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatingRuleMember" ADD CONSTRAINT "SeatingRuleMember_guestId_fkey" FOREIGN KEY ("guestId") REFERENCES "Guest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SeatingRuleMember" ADD CONSTRAINT "SeatingRuleMember_householdId_fkey" FOREIGN KEY ("householdId") REFERENCES "Household"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorPlanVersion" ADD CONSTRAINT "FloorPlanVersion_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FloorPlanVersion" ADD CONSTRAINT "FloorPlanVersion_planId_fkey" FOREIGN KEY ("planId") REFERENCES "FloorPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Studio" ADD CONSTRAINT "Studio_logoFileId_fkey" FOREIGN KEY ("logoFileId") REFERENCES "StoredFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioMember" ADD CONSTRAINT "StudioMember_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StudioMember" ADD CONSTRAINT "StudioMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "HallTemplate" ADD CONSTRAINT "HallTemplate_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_invitedByUserId_fkey" FOREIGN KEY ("invitedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_acceptedByUserId_fkey" FOREIGN KEY ("acceptedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "NotificationLog" ADD CONSTRAINT "NotificationLog_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActivityLog" ADD CONSTRAINT "ActivityLog_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Wedding" ADD CONSTRAINT "Wedding_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeddingMember" ADD CONSTRAINT "WeddingMember_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeddingMember" ADD CONSTRAINT "WeddingMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeddingStudioLink" ADD CONSTRAINT "WeddingStudioLink_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WeddingStudioLink" ADD CONSTRAINT "WeddingStudioLink_studioId_fkey" FOREIGN KEY ("studioId") REFERENCES "Studio"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_weddingId_fkey" FOREIGN KEY ("weddingId") REFERENCES "Wedding"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Rules the schema language cannot express.

CREATE UNIQUE INDEX "WeddingStudioLink_active_key" ON "WeddingStudioLink" ("weddingId") WHERE "unlinkedAt" IS NULL;
-- A studio cannot be deleted while a link is active: unlinking records the couple's grace first.
ALTER TABLE "WeddingStudioLink" ADD CONSTRAINT "WeddingStudioLink_active_studio_check" CHECK ("studioId" IS NOT NULL OR "unlinkedAt" IS NOT NULL);
CREATE UNIQUE INDEX "DeletionRequest_pending_account_key" ON "DeletionRequest" ("userId") WHERE "kind" = 'account' AND "cancelledAt" IS NULL AND "executedAt" IS NULL;
CREATE UNIQUE INDEX "DeletionRequest_pending_wedding_key" ON "DeletionRequest" ("weddingId") WHERE "kind" = 'wedding' AND "cancelledAt" IS NULL AND "executedAt" IS NULL;

ALTER TABLE "User" ADD CONSTRAINT "User_email_lowercase" CHECK ("email" = lower("email"));

ALTER TABLE "Studio" ADD CONSTRAINT "Studio_subdomain_format" CHECK ("subdomain" ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$');
ALTER TABLE "Studio" ADD CONSTRAINT "Studio_accent_format" CHECK ("accentColor" ~ '^#[0-9a-f]{6}$');

ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_target" CHECK (
  ("kind" = 'studio_member' AND "studioId" IS NOT NULL AND "weddingId" IS NULL)
  OR ("kind" <> 'studio_member' AND "weddingId" IS NOT NULL)
);

ALTER TABLE "Wedding" ADD CONSTRAINT "Wedding_locales" CHECK (cardinality("locales") > 0 AND "defaultLocale" = ANY ("locales"));
ALTER TABLE "Wedding" ADD CONSTRAINT "Wedding_finder_window" CHECK ("finderDaysBefore" >= 0 AND "finderDaysAfter" >= 0);

ALTER TABLE "Event" ADD CONSTRAINT "Event_times" CHECK (
  "startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND ("endTime" IS NULL OR "endTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);

ALTER TABLE "Household" ADD CONSTRAINT "Household_plus_ones" CHECK ("plusOnesAllowed" >= 0);
ALTER TABLE "Guest" ADD CONSTRAINT "Guest_first_name" CHECK (length("firstName") > 0);
ALTER TABLE "InviteToken" ADD CONSTRAINT "InviteToken_generation" CHECK ("generation" > 0);

ALTER TABLE "DietaryNote" ADD CONSTRAINT "DietaryNote_consent" CHECK (
  "text" IS NULL
  OR ("consentAt" IS NOT NULL AND "consentVersion" IS NOT NULL AND "consentSource" IS NOT NULL AND "withdrawnAt" IS NULL)
);

ALTER TABLE "FloorPlan" ADD CONSTRAINT "FloorPlan_size" CHECK ("widthCm" > 0 AND "heightCm" > 0 AND "gridCm" BETWEEN 10 AND 25);
ALTER TABLE "HallTemplate" ADD CONSTRAINT "HallTemplate_size" CHECK ("widthCm" > 0 AND "heightCm" > 0 AND "gridCm" BETWEEN 10 AND 25);
ALTER TABLE "FloorElement" ADD CONSTRAINT "FloorElement_size" CHECK ("w" > 0 AND "h" > 0 AND "seatCount" >= 0);

ALTER TABLE "SeatAssignment" ADD CONSTRAINT "SeatAssignment_seat_pair" CHECK (("elementId" IS NULL) = ("seatIndex" IS NULL));
ALTER TABLE "SeatAssignment" ADD CONSTRAINT "SeatAssignment_seat_index" CHECK ("seatIndex" >= 0);
ALTER TABLE "SeatAssignment" ADD CONSTRAINT "SeatAssignment_displaced" CHECK (
  "elementId" IS NULL
  OR ("displacedFromElementId" IS NULL AND "displacedFromSeatIndex" IS NULL AND "displacedFromLabel" IS NULL)
);

ALTER TABLE "SeatingRuleMember" ADD CONSTRAINT "SeatingRuleMember_one_subject" CHECK (num_nonnulls("guestId", "householdId") = 1);

ALTER TABLE "TimelineItem" ADD CONSTRAINT "TimelineItem_time" CHECK (
  "startTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND "dayOffset" >= 0
);

ALTER TABLE "BudgetItem" ADD CONSTRAINT "BudgetItem_amounts" CHECK ("plannedMinor" >= 0 AND "actualMinor" >= 0);
ALTER TABLE "Vendor" ADD CONSTRAINT "Vendor_total" CHECK ("totalMinor" >= 0);
ALTER TABLE "VendorPayment" ADD CONSTRAINT "VendorPayment_amount" CHECK ("amountMinor" > 0);
ALTER TABLE "VendorPayment" ADD CONSTRAINT "VendorPayment_paid_date" CHECK ("status" <> 'paid' OR "paidOn" IS NOT NULL);
ALTER TABLE "PlanPrice" ADD CONSTRAINT "PlanPrice_amount" CHECK ("amountMinor" >= 0);
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_amount" CHECK ("amountMinor" >= 0);
