import type { SharingInviteServiceInterface } from "./types";

export type TestSharingInviteServiceOptions = {
  sendInviteSignInOtp?: (params: {
    email: string;
    emailRedirectTo: string;
  }) => Promise<void>;
};

export class TestSharingInviteService implements SharingInviteServiceInterface {
  constructor(private options: TestSharingInviteServiceOptions = {}) {}

  async sendInviteSignInOtp(params: {
    email: string;
    emailRedirectTo: string;
  }): Promise<void> {
    if (this.options.sendInviteSignInOtp) {
      await this.options.sendInviteSignInOtp({
        email: params.email,
        emailRedirectTo: params.emailRedirectTo,
      });
    }
  }
}
