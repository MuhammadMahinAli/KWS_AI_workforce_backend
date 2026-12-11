import { ErrorRequestHandler, Request, RequestHandler, Response } from "express";

// Express 4 does not forward rejected promises from route handlers.
export function asyncRoute(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    void handler(req, res).catch(next);
  };
}

export const handleError: ErrorRequestHandler = (error: unknown, req, res, next) => {
  if (res.headersSent) {
    next(new Error("Response already started"));
    return;
  }

  const type = error instanceof Error && "type" in error ? error.type : undefined;
  if (type === "entity.too.large") {
    res.status(413).json({ success: false, message: "Payload too large" });
    return;
  }
  if (type === "charset.unsupported" || type === "encoding.unsupported") {
    res.status(415).json({ success: false, message: "Unsupported encoding" });
    return;
  }
  if (type === "entity.parse.failed" || type === "request.size.invalid" || error instanceof URIError) {
    res.status(400).json({ success: false, message: "Invalid request" });
    return;
  }

  // Request bodies, URLs and driver errors may contain personal information.
  console.error("Request failed", { requestId: res.getHeader("X-Request-ID") });
  const isForm = req.route?.path === "/contact" || req.route?.path === "/demo";
  res.status(500).json({
    success: false,
    message: isForm ? "Server error. Please try again." : "Server error",
  });
};
