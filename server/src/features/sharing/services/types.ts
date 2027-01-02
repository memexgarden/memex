export interface SharingInviteServiceInterface {
  sendInviteSignInOtp(params: {
    email: string;
    emailRedirectTo: string;
  }): Promise<void>;
}
