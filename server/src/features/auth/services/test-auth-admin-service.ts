import { MEMEX_API_KEY_HEADER } from "@app/common/features/core/utils/public-endpoints";
import type { TestBackend } from "../../core/tests/api";
import { AuthAdminService } from "./auth-admin-service";

/** Deletes the real sign-in of an account on the isolated backend. */
export class TestAuthAdminService extends AuthAdminService {
  constructor(
    private readonly stack: Pick<
      TestBackend["stack"],
      "authApiUrl" | "serviceRoleKey"
    >,
  ) {
    super({});
  }

  async deleteUser(userId: string): Promise<void> {
    const { authApiUrl, serviceRoleKey } = this.stack;
    const response = await fetch(`${authApiUrl}/admin/users/${userId}`, {
      method: "DELETE",
      headers: {
        [MEMEX_API_KEY_HEADER]: serviceRoleKey,
        authorization: `Bearer ${serviceRoleKey}`,
      },
    });
    if (!response.ok)
      throw new Error(`The sign-in was not deleted (HTTP ${response.status})`);
  }
}
