import { describe, expect, expectTypeOf, it } from "vitest";
import { getVoiceResponse } from "../../core/internal.js";
import { S3CommandName, S3NotificationName, s3Request } from "./protocol.js";

describe("S3CommandName and S3NotificationName", () => {
  it("exposes frozen command names matching the TS6 wire protocol", () => {
    expect(Object.isFrozen(S3CommandName)).toBe(true);
    expect(S3CommandName).toEqual({
      DeleteFile: "s3ft_deletefile",
      DeleteFiles: "s3ft_deletefiles",
      GetPresignedURL: "s3ft_getpresignedurl",
      ListFiles: "s3ft_list_files",
      RenameFile: "s3ft_renamefile",
      RenameFiles: "s3ft_renamefiles",
      UploadDoneNotification: "s3ft_upload_done_notification",
    });
    expectTypeOf<S3CommandName>().toEqualTypeOf<
      | "s3ft_deletefile"
      | "s3ft_deletefiles"
      | "s3ft_getpresignedurl"
      | "s3ft_list_files"
      | "s3ft_renamefile"
      | "s3ft_renamefiles"
      | "s3ft_upload_done_notification"
    >();
  });

  it("exposes frozen notification names matching the TS6 wire protocol", () => {
    expect(Object.isFrozen(S3NotificationName)).toBe(true);
    expect(S3NotificationName).toEqual({
      PresignedURLs: "notify_presigned_urls",
      Delete: "notify_s3ft_delete",
      FileList: "notify_s3ft_file_list",
      Rename: "notify_s3ft_rename",
      UploadDone: "notify_s3ft_upload_done",
    });
    expectTypeOf<S3NotificationName>().toEqualTypeOf<
      | "notify_presigned_urls"
      | "notify_s3ft_delete"
      | "notify_s3ft_file_list"
      | "notify_s3ft_rename"
      | "notify_s3ft_upload_done"
    >();
  });
});

describe("s3Request withVoiceResponse specs", () => {
  it.each([
    [
      S3CommandName.GetPresignedURL,
      { correlated: { notifications: [S3NotificationName.PresignedURLs], key: "return_code" } },
    ],
    [
      S3CommandName.ListFiles,
      { correlated: { notifications: [S3NotificationName.FileList], key: "return_code" } },
    ],
    [
      S3CommandName.DeleteFile,
      {
        correlated: {
          notifications: [S3NotificationName.Delete],
          key: "return_code",
          endsCommand: true,
        },
      },
    ],
    [
      S3CommandName.DeleteFiles,
      {
        correlated: {
          notifications: [S3NotificationName.Delete],
          key: "return_code",
          endsCommand: true,
        },
      },
    ],
    [
      S3CommandName.RenameFile,
      {
        correlated: {
          notifications: [S3NotificationName.Rename],
          key: "return_code",
          endsCommand: true,
        },
      },
    ],
    [
      S3CommandName.RenameFiles,
      {
        correlated: {
          notifications: [S3NotificationName.Rename],
          key: "return_code",
          endsCommand: true,
        },
      },
    ],
    [
      S3CommandName.UploadDoneNotification,
      {
        correlated: {
          notifications: [S3NotificationName.UploadDone],
          key: "return_code",
          endsCommand: true,
        },
      },
    ],
  ])("attaches the exact ResponseSpec to %s", (command, expectedSpec) => {
    const req = s3Request(command, { params: [["chid", 1n]] });
    expect(req.command).toBe(command);
    expect(getVoiceResponse(req)).toEqual(expectedSpec);
    expect(Object.keys(req)).toEqual(["command", "params"]);
  });
});
