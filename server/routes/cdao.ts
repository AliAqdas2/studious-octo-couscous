import {
  Router,
  type NextFunction,
  type Request,
  type RequestHandler,
  type Response,
} from "express";
import { AppError } from "../lib/errors.js";
import { requireCdaoApiKey } from "../middleware/cdaoApiKey.js";
import { rateLimit } from "../middleware/rateLimit.js";
import { getClient } from "../services/cdao/clients.js";
import { getCompany, listCompanies } from "../services/cdao/companies.js";
import { getEvent, listEvents } from "../services/cdao/events.js";
import { getLead, listLeads } from "../services/cdao/leads.js";
import { addLeadActivity, updateLead } from "../services/cdao/leadWrites.js";
import { getPipeline } from "../services/cdao/pipeline.js";

/**
 * API for the Mangia DC CDAO gateway, mounted at /api/cdao/v1.
 * - Authenticated only by the dedicated CDAO API key, never a user session.
 * - Read-only except two lead writes (PATCH /leads/:id, POST /leads/:id/activities);
 *   every other method and path is rejected with 405 before authentication.
 * - Self-contained: unknown paths and errors are answered here, so requests
 *   never fall through to JWT routers and database errors never reach the caller.
 */
const router = Router();

router.use(rateLimit({ windowMs: 60_000, max: 120, name: "cdao" }));

const LEAD_WRITE_ROUTES: ReadonlyArray<{ method: string; path: RegExp }> = [
  { method: "PATCH", path: /^\/leads\/[^/]+\/?$/ },
  { method: "POST", path: /^\/leads\/[^/]+\/activities\/?$/ },
];

router.use((req, res, next) => {
  const isRead = req.method === "GET" || req.method === "HEAD";
  const isLeadWrite = LEAD_WRITE_ROUTES.some(
    (route) => route.method === req.method && route.path.test(req.path)
  );
  if (isRead || isLeadWrite) {
    next();
    return;
  }
  res.setHeader("Allow", "GET, HEAD, PATCH, POST");
  res.status(405).json({ error: "Method not allowed on this CDAO API path" });
});

router.use(requireCdaoApiKey);

function handle(load: (req: Request) => Promise<unknown>): RequestHandler {
  return (req, res, next) => {
    load(req).then((body) => {
      res.json(body);
    }, next);
  };
}

router.get("/companies", handle((req) => listCompanies(req.query)));
router.get("/companies/:companyId", handle((req) => getCompany(req.params.companyId)));
router.get("/leads", handle((req) => listLeads(req.query)));
router.get("/leads/:leadId", handle((req) => getLead(req.params.leadId)));
router.get("/events", handle((req) => listEvents(req.query)));
router.get("/events/:eventId", handle((req) => getEvent(req.params.eventId)));
router.get("/clients/:clientId", handle((req) => getClient(req.params.clientId)));
router.get("/pipeline", handle((req) => getPipeline(req.query)));

router.patch("/leads/:leadId", handle((req) => updateLead(req.params.leadId, req.body)));
router.post("/leads/:leadId/activities", (req, res, next) => {
  addLeadActivity(req.params.leadId, req.body).then((body) => {
    res.status(201).json(body);
  }, next);
});

router.use((_req: Request, res: Response) => {
  res.status(404).json({ error: "Not found" });
});

router.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof AppError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  console.error("[cdao] request failed:", err);
  res.status(500).json({ error: "Internal server error" });
});

export default router;
