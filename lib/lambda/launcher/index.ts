import { Logger } from "@aws-lambda-powertools/logger";
import {
  SageMakerClient,
  DescribeSpaceCommand,
  CreateSpaceCommand,
  ListSpacesCommand,
  DescribeAppCommand,
  CreateAppCommand,
  DeleteAppCommand,
  CreatePresignedDomainUrlCommand,
  DescribeUserProfileCommand,
  CreateUserProfileCommand,
  AppType,
  AppInstanceType,
} from "@aws-sdk/client-sagemaker";
import type {
  APIGatewayProxyEvent,
  APIGatewayProxyResult,
} from "aws-lambda";

const logger = new Logger({ serviceName: "gennai-sandbox-launcher" });
const client = new SageMakerClient({});

const DOMAIN_ID = process.env.DOMAIN_ID!;
const MAX_CONCURRENT_SPACES = parseInt(
  process.env.MAX_CONCURRENT_SPACES ?? "10",
  10
);
const INSTANCE_TYPE = process.env.INSTANCE_TYPE ?? "ml.t3.medium";
const SAGEMAKER_EXECUTION_ROLE_ARN =
  process.env.SAGEMAKER_EXECUTION_ROLE_ARN!;

const POLL_INTERVAL_MS = 10_000;
const MAX_POLL_ATTEMPTS = 24; // 4 minutes

// ============================================================
// Utility functions
// ============================================================

function sanitizeForSageMaker(input: string): string {
  return input
    .replace(/[^a-zA-Z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .substring(0, 63);
}

function getSpaceName(userId: string): string {
  return sanitizeForSageMaker(`sandbox-${userId}`);
}

function getUserProfileName(userId: string): string {
  return sanitizeForSageMaker(`user-${userId}`);
}

function response(
  statusCode: number,
  body: Record<string, unknown>
): APIGatewayProxyResult {
  return {
    statusCode,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers":
        "Content-Type,Authorization,X-Amz-Date,X-Api-Key",
      "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    },
    body: JSON.stringify(body),
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ============================================================
// SageMaker operations
// ============================================================

async function ensureUserProfile(userProfileName: string): Promise<void> {
  try {
    await client.send(
      new DescribeUserProfileCommand({
        DomainId: DOMAIN_ID,
        UserProfileName: userProfileName,
      })
    );
    logger.info("User profile already exists", { userProfileName });
  } catch (error: unknown) {
    const err = error as { name?: string };
    if (
      err.name === "ResourceNotFound" ||
      err.name === "ValidationException"
    ) {
      logger.info("Creating user profile", { userProfileName });
      await client.send(
        new CreateUserProfileCommand({
          DomainId: DOMAIN_ID,
          UserProfileName: userProfileName,
        })
      );
      logger.info("User profile created", { userProfileName });
    } else {
      throw error;
    }
  }
}

async function checkConcurrentSpaceLimit(): Promise<{
  withinLimit: boolean;
  activeCount: number;
}> {
  const result = await client.send(
    new ListSpacesCommand({
      DomainIdEquals: DOMAIN_ID,
    })
  );

  const activeSpaces = (result.Spaces ?? []).filter(
    (s) => s.Status === "InService"
  );

  return {
    withinLimit: activeSpaces.length < MAX_CONCURRENT_SPACES,
    activeCount: activeSpaces.length,
  };
}

interface ResourceInfo {
  exists: boolean;
  status?: string;
}

async function getSpaceStatus(spaceName: string): Promise<ResourceInfo> {
  try {
    const result = await client.send(
      new DescribeSpaceCommand({
        DomainId: DOMAIN_ID,
        SpaceName: spaceName,
      })
    );
    return { exists: true, status: result.Status };
  } catch (error: unknown) {
    const err = error as { name?: string };
    if (err.name === "ResourceNotFound") {
      return { exists: false };
    }
    throw error;
  }
}

async function getAppStatus(
  spaceName: string,
  appName: string
): Promise<ResourceInfo> {
  try {
    const result = await client.send(
      new DescribeAppCommand({
        DomainId: DOMAIN_ID,
        SpaceName: spaceName,
        AppType: AppType.CodeEditor,
        AppName: appName,
      })
    );
    return { exists: true, status: result.Status };
  } catch (error: unknown) {
    const err = error as { name?: string };
    if (err.name === "ResourceNotFound") {
      return { exists: false };
    }
    throw error;
  }
}

async function createSpace(
  spaceName: string,
  userProfileName: string
): Promise<void> {
  logger.info("Creating space", { spaceName, userProfileName });

  await client.send(
    new CreateSpaceCommand({
      DomainId: DOMAIN_ID,
      SpaceName: spaceName,
      SpaceSettings: {
        AppType: AppType.CodeEditor,
        SpaceStorageSettings: {
          EbsStorageSettings: {
            EbsVolumeSizeInGb: 30,
          },
        },
        CodeEditorAppSettings: {
          DefaultResourceSpec: {
            InstanceType: INSTANCE_TYPE as AppInstanceType,
          },
        },
      },
      OwnershipSettings: {
        OwnerUserProfileName: userProfileName,
      },
      SpaceSharingSettings: {
        SharingType: "Private",
      },
    })
  );

  logger.info("Space creation initiated", { spaceName });
}

async function waitForSpaceReady(spaceName: string): Promise<void> {
  for (let attempt = 1; attempt <= MAX_POLL_ATTEMPTS; attempt++) {
    const info = await getSpaceStatus(spaceName);
    logger.info("Polling space status", {
      spaceName,
      status: info.status,
      attempt,
    });

    if (info.status === "InService") {
      return;
    }
    if (info.status === "Failed") {
      throw new Error(`Space creation failed: ${spaceName}`);
    }
    if (info.status === "Deleting" || info.status === "Delete_Failed") {
      throw new Error(
        `Space is in unexpected state ${info.status}: ${spaceName}`
      );
    }

    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for space to become ready: ${spaceName}`
  );
}

async function createApp(
  spaceName: string,
  appName: string
): Promise<void> {
  logger.info("Creating app", { spaceName, appName, INSTANCE_TYPE });

  await client.send(
    new CreateAppCommand({
      DomainId: DOMAIN_ID,
      SpaceName: spaceName,
      AppType: AppType.CodeEditor,
      AppName: appName,
      ResourceSpec: {
        InstanceType: INSTANCE_TYPE as AppInstanceType,
      },
    })
  );

  logger.info("App creation initiated", { spaceName, appName });
}

async function waitForAppReady(
  spaceName: string,
  appName: string
): Promise<void> {
  for (let attempt = 1; attempt <= MAX_POLL_ATTEMPTS; attempt++) {
    const info = await getAppStatus(spaceName, appName);
    logger.info("Polling app status", {
      spaceName,
      appName,
      status: info.status,
      attempt,
    });

    if (info.status === "InService") {
      return;
    }
    if (info.status === "Failed") {
      throw new Error(
        `App creation failed: ${spaceName}/${appName}`
      );
    }
    if (info.status === "Deleting" || info.status === "Deleted") {
      throw new Error(
        `App is in unexpected state ${info.status}: ${spaceName}/${appName}`
      );
    }

    await sleep(POLL_INTERVAL_MS);
  }

  throw new Error(
    `Timed out waiting for app to become ready: ${spaceName}/${appName}`
  );
}

async function stopApp(
  spaceName: string,
  appName: string
): Promise<void> {
  logger.info("Deleting app (stopping space)", { spaceName, appName });

  await client.send(
    new DeleteAppCommand({
      DomainId: DOMAIN_ID,
      SpaceName: spaceName,
      AppType: AppType.CodeEditor,
      AppName: appName,
    })
  );

  logger.info("App delete initiated", { spaceName, appName });
}

async function generatePresignedUrl(
  userProfileName: string
): Promise<string> {
  const result = await client.send(
    new CreatePresignedDomainUrlCommand({
      DomainId: DOMAIN_ID,
      UserProfileName: userProfileName,
      SessionExpirationDurationInSeconds: 43200, // 12 hours
      ExpiresInSeconds: 300, // URL valid for 5 minutes
    })
  );

  if (!result.AuthorizedUrl) {
    throw new Error("Failed to generate presigned URL");
  }

  return result.AuthorizedUrl;
}

// ============================================================
// Route handlers
// ============================================================

async function handleLaunch(
  userId: string,
  email: string
): Promise<APIGatewayProxyResult> {
  const spaceName = getSpaceName(userId);
  const userProfileName = getUserProfileName(userId);
  const appName = "default";

  logger.info("Handling launch request", {
    userId,
    email,
    spaceName,
    userProfileName,
  });

  // Step 1: Ensure user profile exists
  await ensureUserProfile(userProfileName);

  // Step 2: Check space status
  const spaceInfo = await getSpaceStatus(spaceName);

  if (!spaceInfo.exists) {
    // Check concurrent space limit before creating
    const { withinLimit, activeCount } =
      await checkConcurrentSpaceLimit();
    if (!withinLimit) {
      logger.warn("Concurrent space limit reached", {
        activeCount,
        maxConcurrentSpaces: MAX_CONCURRENT_SPACES,
      });
      return response(429, {
        error: "TooManyConcurrentSpaces",
        message: `同時起動上限（${MAX_CONCURRENT_SPACES}）に達しています。しばらく待ってから再度お試しください。`,
        activeCount,
      });
    }

    // Create space and wait for it to be ready
    await createSpace(spaceName, userProfileName);
    await waitForSpaceReady(spaceName);

    // Create app in the space
    await createApp(spaceName, appName);
    await waitForAppReady(spaceName, appName);
  } else {
    // Space exists - check if app is running
    const appInfo = await getAppStatus(spaceName, appName);

    if (!appInfo.exists || appInfo.status === "Deleted") {
      // App doesn't exist or was deleted - create it
      await createApp(spaceName, appName);
      await waitForAppReady(spaceName, appName);
    } else if (appInfo.status === "InService") {
      logger.info("App already running", { spaceName, appName });
    } else if (appInfo.status === "Pending") {
      // App is starting up - wait for it
      await waitForAppReady(spaceName, appName);
    } else {
      // Failed, Deleting, or unknown state
      return response(409, {
        error: "SpaceInUnexpectedState",
        message: `Code Editor が予期しない状態（${appInfo.status}）です。管理者にお問い合わせください。`,
        spaceName,
        appStatus: appInfo.status,
      });
    }
  }

  // Step 3: Generate presigned URL
  const presignedUrl = await generatePresignedUrl(userProfileName);

  logger.info("Launch completed successfully", { spaceName, userId });

  return response(200, {
    presignedUrl,
    spaceName,
    message: "Code Editor の準備が完了しました。",
  });
}

async function handleStatus(
  userId: string
): Promise<APIGatewayProxyResult> {
  const spaceName = getSpaceName(userId);
  const userProfileName = getUserProfileName(userId);
  const appName = "default";

  logger.info("Handling status request", { userId, spaceName });

  const spaceInfo = await getSpaceStatus(spaceName);

  if (!spaceInfo.exists) {
    return response(200, {
      spaceName,
      userProfileName,
      spaceStatus: "NotFound",
      appStatus: "NotFound",
      isRunning: false,
    });
  }

  const appInfo = await getAppStatus(spaceName, appName);

  return response(200, {
    spaceName,
    userProfileName,
    spaceStatus: spaceInfo.status,
    appStatus: appInfo.exists ? appInfo.status : "NotFound",
    isRunning: appInfo.status === "InService",
  });
}

async function handleStop(
  userId: string
): Promise<APIGatewayProxyResult> {
  const spaceName = getSpaceName(userId);
  const appName = "default";

  logger.info("Handling stop request", { userId, spaceName });

  const appInfo = await getAppStatus(spaceName, appName);

  if (!appInfo.exists || appInfo.status === "Deleted") {
    return response(200, {
      spaceName,
      message: "Code Editor は既に停止しています。",
    });
  }

  if (appInfo.status === "Deleting") {
    return response(200, {
      spaceName,
      message: "Code Editor は現在停止処理中です。",
    });
  }

  if (appInfo.status === "InService" || appInfo.status === "Pending") {
    await stopApp(spaceName, appName);
    return response(200, {
      spaceName,
      message: "Code Editor の停止を開始しました。",
    });
  }

  return response(409, {
    error: "UnexpectedState",
    message: `Code Editor が予期しない状態（${appInfo.status}）です。`,
    spaceName,
    appStatus: appInfo.status,
  });
}

// ============================================================
// Main handler
// ============================================================

export const handler = async (
  event: APIGatewayProxyEvent
): Promise<APIGatewayProxyResult> => {
  logger.info("Received event", {
    httpMethod: event.httpMethod,
    path: event.path,
    resource: event.resource,
  });

  try {
    // Extract user info from Cognito authorizer
    const claims = event.requestContext.authorizer?.claims;
    if (!claims) {
      return response(401, {
        error: "Unauthorized",
        message: "認証情報が見つかりません。",
      });
    }

    const userId = claims.sub as string;
    const email = (claims.email as string) ?? "unknown";
    const groupsRaw = (claims["cognito:groups"] as string) ?? "";
    const groups = groupsRaw
      .split(",")
      .map((g: string) => g.trim())
      .filter(Boolean);

    logger.info("User info", { userId, email, groups });

    // Verify sandbox-user group membership
    if (!groups.includes("sandbox-user")) {
      logger.warn("User not authorized for sandbox", {
        userId,
        email,
        groups,
      });
      return response(403, {
        error: "Forbidden",
        message:
          "sandbox-user グループに所属していないため、アクセスできません。",
      });
    }

    // Route request
    const { httpMethod, resource } = event;

    if (httpMethod === "POST" && resource === "/sandbox/launch") {
      return await handleLaunch(userId, email);
    }

    if (httpMethod === "GET" && resource === "/sandbox/status") {
      return await handleStatus(userId);
    }

    if (httpMethod === "DELETE" && resource === "/sandbox/stop") {
      return await handleStop(userId);
    }

    return response(404, {
      error: "NotFound",
      message: "指定されたエンドポイントが見つかりません。",
    });
  } catch (error: unknown) {
    const err = error as Error;
    logger.error("Unhandled error", {
      error: err.message,
      stack: err.stack,
    });

    return response(500, {
      error: "InternalServerError",
      message: "内部エラーが発生しました。管理者にお問い合わせください。",
    });
  }
};
