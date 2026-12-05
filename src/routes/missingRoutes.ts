import express from "express";
import middleware from "../utils/middleware";
import {
  getMissingReportHandler,
  getStoreMissingStatusHandler,
  getThresholdsHandler,
  postMissingCheck,
  listChecksHandler,
  getCheckHandler,
  putCheckHandler,
  deleteCheckHandler,
  putThresholdHandler,
} from "../controllers/missingReportController";

const router = express.Router();

router.post("/checks", middleware.authorizeRole(["admin", "employee"]), postMissingCheck);
const staff = middleware.authorizeRole(["admin", "employee"]);
router.get("/checks", staff, listChecksHandler);
router.get("/checks/:checkId", staff, getCheckHandler);
router.put("/checks/:checkId", staff, putCheckHandler);
router.delete("/checks/:checkId", staff, deleteCheckHandler);
router.get(
  "/store-status",
  middleware.authorizeRole(["admin", "employee"]),
  getStoreMissingStatusHandler
);
router.get("/report", middleware.authorizeRole(["admin"]), getMissingReportHandler);
router.get("/thresholds", middleware.authorizeRole(["admin"]), getThresholdsHandler);
router.put("/thresholds", middleware.authorizeRole(["admin"]), putThresholdHandler);

export default router;
