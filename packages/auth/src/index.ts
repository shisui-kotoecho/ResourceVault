export {
  ConsoleEmailProvider,
  createEmailProvider,
  SmtpEmailProvider,
  type ConsoleEmailOptions,
  type EmailMessage,
  type EmailProvider,
  type SmtpConfig,
} from "./email";
export { AuthError, type AuthErrorCode } from "./errors";
export {
  AUTH_RESERVED_USERNAMES,
  AUTH_USERNAME_REGEX,
  GENERIC_INVALID_CREDENTIALS_MESSAGE,
  normalizeAuthUsername,
  signInWithIdentifier,
  validateAuthUsername,
  type SignInWithIdentifierInput,
} from "./identifier";
export {
  computeEffectivePermissions,
  getRolePermissions,
  WorkspaceAuthorizationService,
  type AuthorizationService,
  type UserWorkspaceSummary,
  type WorkspaceMembershipInfo,
} from "./permissions";
export { provisionPersonalWorkspace, type ProvisionedWorkspaceResult } from "./provisioning";
export {
  createAuth,
  getAuth,
  requireActorFromHeaders,
  resetAuthSingleton,
  resolveActorFromHeaders,
  type AuthInstance,
  type CreateAuthOptions,
} from "./server";
export {
  ApiTokenService,
  generateRawApiToken,
  hashApiToken,
  type CreateApiTokenInput,
  type CreatedApiToken,
} from "./tokens";
