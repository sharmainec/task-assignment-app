import type { ErrorRequestHandler, RequestHandler } from "express";
import pg from "pg";
import { z } from "zod";

export type ErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "PAYLOAD_TOO_LARGE"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "UNKNOWN_SKILL"
  | "UNKNOWN_DEVELOPER"
  | "SKILL_MISMATCH"
  | "SUBTASKS_NOT_DONE"
  | "PARENT_TASK_DONE"
  | "SKILL_IDENTIFICATION_UNAVAILABLE"
  | "INTERNAL_ERROR";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
  }
}

const bodyParserErrors: Record<string, () => ApiError> = {
  "entity.parse.failed": () => new ApiError(400, "VALIDATION_ERROR", "Request body is not valid JSON"),
  "entity.too.large": () => new ApiError(413, "PAYLOAD_TOO_LARGE", "The request is larger than 512 KB, more than the largest task tree allowed"),
  "charset.unsupported": () => new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Request body must be UTF-8 JSON"),
  "encoding.unsupported": () => new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Request body encoding is not supported"),
};

function skillMismatch(error: pg.DatabaseError): ApiError {
  const missingSkills = (error.detail ?? "").replace(/^missing_skills=/, "").split(",");
  return new ApiError(422, "SKILL_MISMATCH", `The developer is missing required skills: ${missingSkills.join(", ")}`, {
    missingSkills,
  });
}

function idsIn(detail: string | undefined, key: string): number[] {
  return (detail ?? "").replace(`${key}=`, "").split(",").map(Number);
}

const ruleErrors: Record<string, (error: pg.DatabaseError) => ApiError> = {
  task_assignee_has_required_skills: skillMismatch,
  task_done_requires_subtasks_done: (error) => {
    const subtaskIds = idsIn(error.detail, "subtask_ids");
    return new ApiError(422, "SUBTASKS_NOT_DONE", `Every subtask must be Done first. Not Done: ${subtaskIds.join(", ")}`, {
      subtaskIds,
    });
  },
  subtask_reopen_requires_parent_not_done: (error) => {
    const [parentId] = idsIn(error.detail, "parent_id");
    return new ApiError(422, "PARENT_TASK_DONE", `The parent task ${parentId} is Done. Reopen it first.`, { parentId });
  },
};

function bodyParserType(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "type" in error && typeof error.type === "string") {
    return error.type;
  }
  return undefined;
}

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error instanceof z.ZodError) {
    const issues = error.issues.map((issue) => ({ path: issue.path.map(String).join("."), message: issue.message }));
    return new ApiError(400, "VALIDATION_ERROR", "Request is not valid", { issues });
  }
  if (error instanceof URIError) {
    return new ApiError(400, "VALIDATION_ERROR", "The URL path is not valid percent-encoding");
  }
  if (error instanceof pg.DatabaseError && error.code === "23514") {
    const fromRule = ruleErrors[error.constraint ?? ""];
    if (fromRule) return fromRule(error);
  }
  const fromBodyParser = bodyParserErrors[bodyParserType(error) ?? ""];
  if (fromBodyParser) return fromBodyParser();
  console.error(error);
  return new ApiError(500, "INTERNAL_ERROR", "Something went wrong on the server");
}

export const notFound: RequestHandler = (req) => {
  throw new ApiError(404, "NOT_FOUND", `No route for ${req.method} ${req.path}`);
};

export const errorHandler: ErrorRequestHandler = (error, _req, res, _next) => {
  const { status, code, message, details } = toApiError(error);
  res.status(status).json({ error: details === undefined ? { code, message } : { code, message, details } });
};
