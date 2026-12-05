import { Request, Response } from "express";
import {
  createMissingCheck,
  deleteCheck,
  getCheck,
  listUserChecks,
  updateCheck,
  getMissingReport,
  getStoreMissingStatus,
  getThresholds,
  MissingReportError,
  setThreshold,
} from "../services/missingReportService";

const toList = (value: unknown): string[] =>
  (Array.isArray(value) ? value : [value]).filter(
    (item): item is string => typeof item === "string" && item.length > 0
  );

const toIds = (value: unknown): number[] =>
  toList(value).map(Number).filter((id) => Number.isInteger(id) && id > 0);

const handle = (res: Response, label: string, error: unknown) => {
  if (error instanceof MissingReportError) {
    res.status(error.status).json({ error: error.message });
    return;
  }
  console.error(`Error ${label}:`, error);
  res.status(500).json({ error: "Server error" });
};

export const postMissingCheck = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.user_id;
    if (!userId) {
      res.status(401).json({ error: "Nuk jeni te autorizuar" });
      return;
    }
    const result = await createMissingCheck(userId, req.body);
    res.status(result.duplicate ? 200 : 201).json(result);
  } catch (error) {
    handle(res, "creating missing check", error);
  }
};

export const getMissingReportHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(
      await getMissingReport({
        storeIds: toIds(req.query.store_id),
        categories: toList(req.query.category),
        productIds: toIds(req.query.product_id),
        includeBelow: req.query.include_below === "true",
      })
    );
  } catch (error) {
    handle(res, "fetching missing report", error);
  }
};

export const getStoreMissingStatusHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const storeId = Number(req.query.store_id);
    if (!Number.isInteger(storeId) || storeId <= 0) {
      res.status(400).json({ error: "store_id është i detyrueshëm." });
      return;
    }
    const category = typeof req.query.category === "string" ? req.query.category : "";
    res.json(await getStoreMissingStatus(storeId, category));
  } catch (error) {
    handle(res, "fetching store missing status", error);
  }
};

export const getThresholdsHandler = async (_req: Request, res: Response): Promise<void> => {
  try {
    res.json(await getThresholds());
  } catch (error) {
    handle(res, "fetching missing thresholds", error);
  }
};

export const putThresholdHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const { scope, key, threshold } = req.body ?? {};
    res.json(await setThreshold(scope, key, threshold));
  } catch (error) {
    handle(res, "saving missing threshold", error);
  }
};

const isAdmin = (req: Request) => req.user?.role === "admin";

export const listChecksHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    const userId = req.user?.user_id;
    if (!userId) {
      res.status(401).json({ error: "Nuk jeni te autorizuar" });
      return;
    }
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    res.json(await listUserChecks(userId, offset, limit));
  } catch (error) {
    handle(res, "listing missing checks", error);
  }
};

export const getCheckHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(await getCheck(Number(req.params.checkId), req.user!.user_id, isAdmin(req)));
  } catch (error) {
    handle(res, "fetching missing check", error);
  }
};

export const putCheckHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    res.json(
      await updateCheck(Number(req.params.checkId), req.user!.user_id, isAdmin(req), req.body?.items)
    );
  } catch (error) {
    handle(res, "updating missing check", error);
  }
};

export const deleteCheckHandler = async (req: Request, res: Response): Promise<void> => {
  try {
    await deleteCheck(Number(req.params.checkId), req.user!.user_id, isAdmin(req));
    res.status(204).end();
  } catch (error) {
    handle(res, "deleting missing check", error);
  }
};
