import { describe, it, expect, vi, beforeEach } from "vitest"
import { profileApi } from "./profile.model"
import { api } from "@/lib/api"

describe("profileApi", () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it("passes skipRateLimitToast: true on updateUsername and updatePassword", async () => {
    const patchSpy = vi.spyOn(api, "patch").mockResolvedValue({ data: {} })

    await profileApi.updateUsername("valid_user")
    expect(patchSpy).toHaveBeenCalledWith(
      "/api/v1/users/me/username",
      { username: "valid_user" },
      { skipRateLimitToast: true }
    )

    await profileApi.updatePassword("OldPass123!", "NewPass123!")
    expect(patchSpy).toHaveBeenCalledWith(
      "/api/v1/users/me/password",
      {
        current_password: "OldPass123!",
        new_password: "NewPass123!",
      },
      { skipRateLimitToast: true }
    )
  })
})
