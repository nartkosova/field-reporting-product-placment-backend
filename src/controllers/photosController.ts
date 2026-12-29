// Adds req.file to Express requests, whichever tsconfig the editor picks up.
/// <reference types="multer" />
import { Request, RequestHandler, Response } from "express";
import { dateRange } from "../utils/dateRange";
import db from "../models/db";
import { resolveWorkLogDayId } from "../services/workLogLinkService";
import { extractPublicId } from "../utils/extractIds";
import { RowDataPacket } from "mysql2";
import { PoolConnection } from "mysql2/promise";
import {
  joinPhotoCategories,
  parsePhotoCategories,
} from "../utils/photoCategories";
const { cloudinary } = require("../utils/cloudinary");

const QUARTER_PHOTO_TYPES = new Set(["secondary_position_quarter"]);
const QUARTER_PATTERN = /^Q[1-4]-\d{4}$/;

const replacePhotoCategories = async (
  connection: PoolConnection,
  photoId: number | string,
  categories: string[]
) => {
  await connection.query("DELETE FROM report_photo_categories WHERE photo_id = ?", [photoId]);
  if (!categories.length) return;
  await connection.query(
    "INSERT INTO report_photo_categories (photo_id, category) VALUES ?",
    [categories.map((category) => [photoId, category])]
  );
};

const withTransaction = async <T>(work: (connection: PoolConnection) => Promise<T>) => {
  const connection = await db.promise().getConnection();
  try {
    await connection.beginTransaction();
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const uploadReportPhoto = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const tokenUserId = req.user?.user_id;
    const {
      photo_type,
      category,
      categories,
      store_id,
      company,
      photo_description,
      work_log_day_id,
      work_date,
      quarter,
    } = req.body;

    // Quarterly photos record their reporting quarter next to the category.
    // Older app versions (and photos queued offline before the update) still
    // send the quarter in place of the category; accept that form too.
    const isQuarterPhoto = QUARTER_PHOTO_TYPES.has(photo_type);
    const isQuarter = (value: unknown): value is string =>
      typeof value === "string" && QUARTER_PATTERN.test(value);
    const isLegacyQuarterUpload = isQuarterPhoto && !isQuarter(quarter) && isQuarter(category);
    const resolvedQuarter = isLegacyQuarterUpload ? category : quarter;
    const resolvedCategories = isLegacyQuarterUpload
      ? []
      : parsePhotoCategories(categories, category);

    if (isQuarterPhoto && !isQuarter(resolvedQuarter)) {
      res.status(400).json({ error: "Zgjidh kvartalin e fotos." });
      return;
    }

    if (
      !req.file ||
      !photo_type ||
      (!resolvedCategories.length && !isLegacyQuarterUpload) ||
      !store_id ||
      !tokenUserId ||
      !company
    ) {
      res.status(400).json({ error: "Duhet te mbushen te gjitha fushat!" });
      return;
    }

    const file = req.file as Express.Multer.File;
    if (!file || !file.path) {
      res.status(400).json({ error: "Postimi i fotos deshtoj" });
      return;
    }

    const photoUrl = file.path;
    const resolvedWorkLogDayId = await resolveWorkLogDayId({
      userId: tokenUserId,
      workLogDayId: work_log_day_id ? Number(work_log_day_id) : null,
      workDate: work_date,
    });

    const query = `
      INSERT INTO report_photos 
        (photo_type, photo_url, photo_description, category, quarter, company, user_id, store_id, work_log_day_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;

    await withTransaction(async (connection) => {
      const [inserted] = await connection.execute(query, [
        photo_type,
        photoUrl,
        photo_description || null,
        joinPhotoCategories(resolvedCategories),
        isQuarterPhoto ? resolvedQuarter : null,
        company,
        tokenUserId,
        store_id,
        resolvedWorkLogDayId,
      ]);
      await replacePhotoCategories(
        connection,
        (inserted as { insertId: number }).insertId,
        resolvedCategories
      );
    });

    res.status(201).json({
      message: "Fotoja u ngarkua me sukses",
      url: photoUrl,
    });
  } catch (error) {
    if (error instanceof Error && error.message === "WORK_LOG_DAY_NOT_FOUND") {
      res.status(404).json({ error: "Work log day not found" });
      return;
    }

    console.error("Upload error:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
};

export const getAllReportPhotos = async (req: Request, res: Response) => {
  try {
    const {
      limit = "300",
      offset = "0",
      user_ids,
      store_ids,
      categories,
      photo_types,
      quarters,
      company,
      start_date,
      end_date,
    } = req.query;

    const where: string[] = [];
    const values: any[] = [];

    const parseArray = (input: string | string[] | undefined): string[] =>
      input
        ? (Array.isArray(input) ? input : input.split(",")).map((s) => s.trim())
        : [];

    const userIds = parseArray(user_ids as string | string[] | undefined);
    const storeIds = parseArray(store_ids as string | string[] | undefined);
    const cats = parseArray(categories as string | string[] | undefined);
    const types = parseArray(photo_types as string | string[] | undefined);
    const quarterList = parseArray(quarters as string | string[] | undefined);
    const companyVal = typeof company === "string" ? company.trim() : "";
    const startDate = start_date as string;
    const endDate = end_date as string;

    if (userIds.length) {
      where.push(`rp.user_id IN (${userIds.map(() => "?").join(",")})`);
      values.push(...userIds);
    }
    if (storeIds.length) {
      where.push(`rp.store_id IN (${storeIds.map(() => "?").join(",")})`);
      values.push(...storeIds);
    }
    if (cats.length) {
      where.push(
        `EXISTS (SELECT 1 FROM report_photo_categories rpc WHERE rpc.photo_id = rp.photo_id AND rpc.category IN (${cats
          .map(() => "?")
          .join(",")}))`
      );
      values.push(...cats);
    }
    if (types.length) {
      where.push(`rp.photo_type IN (${types.map(() => "?").join(",")})`);
      values.push(...types);
    }
    if (quarterList.length) {
      // Older quarterly photos keep the quarter in the category column.
      const placeholders = quarterList.map(() => "?").join(",");
      where.push(
        `(rp.quarter IN (${placeholders}) OR (rp.quarter IS NULL AND rp.photo_type IN (${[
          ...QUARTER_PHOTO_TYPES,
        ]
          .map(() => "?")
          .join(",")}) AND rp.category IN (${placeholders})))`
      );
      values.push(...quarterList, ...QUARTER_PHOTO_TYPES, ...quarterList);
    }

    if (companyVal) {
      where.push(`rp.company = ?`);
      values.push(companyVal);
    }
    if (startDate && endDate) {
      const dates = dateRange("rp.created_at", startDate, endDate);
      where.push(...dates.clauses);
      values.push(...dates.params);
    }
    const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const parsedLimit = parseInt(limit as string) || 50;
    const parsedOffset = parseInt(offset as string) || 0;

    const query = `
      SELECT
        rp.photo_id,
        rp.photo_type,
        rp.photo_url,
        rp.photo_description,
        rp.category,
        rp.quarter,
        rp.company,
        rp.user_id,
        u.user AS user,
        rp.store_id,
        s.store_name,
        s.store_code,
        rp.created_at
      FROM report_photos rp
      JOIN users u ON rp.user_id = u.user_id
      JOIN stores s ON rp.store_id = s.store_id
      ${whereClause}
      ORDER BY rp.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const [[results], [countRows]] = await Promise.all([
      db.promise().query(query, [...values, parsedLimit, parsedOffset]),
      db
        .promise()
        .query(`SELECT COUNT(*) AS total FROM report_photos rp ${whereClause}`, values),
    ]);

    const total = (countRows as RowDataPacket[])[0].total;

    res.json({ data: results, total });
  } catch (err) {
    console.error("Error fetching report photos:", err);
    res.status(500).json({ error: "Server error" });
  }
};

export const bulkDeletePhotos: RequestHandler = async (req, res) => {
  const { photoUrls } = req.body as { photoUrls: string[] };

  if (!Array.isArray(photoUrls) || photoUrls.length === 0) {
    res.status(400).json({ error: "URL i Fotos eshte invalide!" });
    return;
  }

  try {
    const results = await Promise.all(
      photoUrls.map(async (url) => {
        const publicId = extractPublicId(url);
        if (!publicId) {
          return { url, status: "failed", reason: "Invalid Cloudinary URL" };
        }

        let cloudResult: string;
        try {
          const cloudRes = await cloudinary.uploader.destroy(publicId, {
            invalidate: true,
          });
          cloudResult = cloudRes.result;
        } catch (cloudErr) {
          console.error(`Cloudinary error for ${publicId}:`, cloudErr);
          cloudResult = "cloudinary-error";
        }

        let dbAffected = 0;
        try {
          const [dbRes] = await db
            .promise()
            .query("DELETE FROM report_photos WHERE photo_url = ?", [url]);
          dbAffected = (dbRes as any).affectedRows || 0;
        } catch (dbErr) {
          console.error(`DB delete error for ${url}:`, dbErr);
        }

        return {
          url,
          status:
            cloudResult === "ok" && dbAffected > 0
              ? "success"
              : cloudResult !== "ok"
              ? "cloudinary-failed"
              : "db-failed",
          cloudResult,
          dbAffected,
        };
      })
    );

    res.status(200).json({ results });
  } catch (err) {
    console.error("Unexpected bulk deletion error:", err);
    res.status(500).json({ error: "Server Error" });
  }
};

export const getReportPhotosByUserId = async (
  req: Request,
  res: Response
): Promise<void> => {
  const user_id = req.user?.user_id;

  if (!user_id) {
    res.status(400).json({ error: "User ID is required" });
    return;
  }

  try {
    const limit = parseInt(req.query.limit as string) || 20;
    const offset = parseInt(req.query.offset as string) || 0;

    const query = `
      SELECT
        rp.photo_id,
        rp.photo_type,
        rp.photo_url,
        rp.photo_description,
        rp.category,
        rp.company,
        rp.user_id,
        u.user AS user,
        rp.store_id,
        s.store_name,
        s.store_code,
        rp.created_at
      FROM report_photos rp
      JOIN users u ON rp.user_id = u.user_id
      JOIN stores s ON rp.store_id = s.store_id
      WHERE rp.user_id = ?
      ORDER BY rp.created_at DESC
      LIMIT ? OFFSET ?
    `;

    const [results] = await db.promise().query(query, [user_id, limit, offset]);

    res.json(results);
  } catch (err) {
    console.error("Error fetching report photos by user ID:", err);
    res.status(500).json({ error: "Internal server error" });
  }
};

export const getReportPhotoByPhotoId = async (
  req: Request,
  res: Response
): Promise<void> => {
  const { photo_id } = req.params;
  const user_id = req.user?.user_id;

  if (!photo_id) {
    res.status(400).json({ error: "Photo ID is required" });
    return;
  }

  if (!user_id) {
    res.status(401).json({ error: "Nuk jeni te autoreziaur" });
    return;
  }

  try {
    const query = `
      SELECT rp.*,
        (SELECT JSON_ARRAYAGG(rpc.category) FROM report_photo_categories rpc WHERE rpc.photo_id = rp.photo_id) AS categories
      FROM report_photos rp
      WHERE rp.photo_id = ? AND rp.user_id = ?
    `;

    const [results] = (await db
      .promise()
      .query(query, [photo_id, user_id])) as [RowDataPacket[], any];

    console.log("Query results:", results);

    if (results.length === 0) {
      res.status(404).json({ error: "Photo not found" });
      return;
    }

    const photo = results[0];
    res.json({ ...photo, categories: parsePhotoCategories(photo.categories, photo.category) });
  } catch (err) {
    console.error("Error fetching report photo by ID:", err);
    res.status(500).json({ error: "Internal server error" });
  }
};

export const updateReportPhoto = async (
  req: Request,
  res: Response
): Promise<void> => {
  const { photo_id } = req.params;
  const { photo_type, category, categories, store_id, photo_description } = req.body;
  const resolvedCategories = parsePhotoCategories(categories, category);

  if (!photo_id || !photo_type || !resolvedCategories.length || !store_id) {
    res.status(400).json({
      error: "Detyrohen te mbushen të gjitha fushat përveq përshkrimit!",
    });
    return;
  }

  try {
    const [rows] = await db
      .promise()
      .query("SELECT photo_url FROM report_photos WHERE photo_id = ?", [
        photo_id,
      ]);
    const existing = (rows as any[])[0];

    if (!existing) {
      res.status(404).json({ error: "Photo not found" });
      return;
    }

    let newPhotoUrl = existing.photo_url;

    if (req.file && req.file.path) {
      const publicId = extractPublicId(existing.photo_url);
      if (publicId) {
        await cloudinary.uploader.destroy(publicId, { invalidate: true });
      }

      const uploadRes = await cloudinary.uploader.upload(req.file.path, {
        folder: "podravka",
      });

      newPhotoUrl = uploadRes.secure_url;
    }

    const query = `
      UPDATE report_photos
      SET photo_type = ?, category = ?, store_id = ?, photo_description = ?, photo_url = ?
      WHERE photo_id = ?
    `;

    const result = await withTransaction(async (connection) => {
      const [updated] = await connection.query(query, [
        photo_type,
        joinPhotoCategories(resolvedCategories),
        store_id,
        photo_description || null,
        newPhotoUrl,
        photo_id,
      ]);
      await replacePhotoCategories(connection, photo_id, resolvedCategories);
      return updated;
    });

    if ((result as any).affectedRows === 0) {
      res.status(404).json({ error: "Fotoja nuk egziston" });
      return;
    }

    res.status(200).json({ message: "Fotoja u ", url: newPhotoUrl });
  } catch (err) {
    console.error("Error updating report photo:", err);
    res.status(500).json({ error: "Internal server error" });
  }
};

export const deleteReportPhoto = async (req: Request, res: Response) => {
  const { photo_id } = req.params;
  const authUser = req.user as { user_id: number; role: string } | undefined;

  if (!photo_id) {
    res.status(400).json({ error: "Photo ID is required" });
    return;
  }

  try {
    const isAdmin = authUser?.role === "admin";

    const whereSql = isAdmin
      ? "SELECT photo_url, user_id FROM report_photos WHERE photo_id = ?"
      : "SELECT photo_url, user_id FROM report_photos WHERE photo_id = ? AND user_id = ?";

    const params: any[] = isAdmin ? [photo_id] : [photo_id, authUser?.user_id];

    const [rows] = (await db.promise().query(whereSql, params)) as [
      RowDataPacket[],
      any
    ];

    if (rows.length === 0) {
      res.status(404).json({ error: "Fotoja nuk egziston" });
      return;
    }

    const photoUrl = rows[0].photo_url as string;

    const publicId = extractPublicId(photoUrl);
    if (publicId) {
      try {
        const cloudRes = await cloudinary.uploader.destroy(publicId, {
          invalidate: true,
        });
        const result = (cloudRes && cloudRes.result) || "";
        if (result !== "ok" && result !== "not found") {
          console.warn(
            `Cloudinary delete returned non-ok for ${publicId}:`,
            result
          );
        }
      } catch (cloudErr) {
        console.warn(
          "Cloudinary delete error (continuing with DB delete):",
          cloudErr
        );
      }
    } else {
      console.warn(
        "Could not extract Cloudinary publicId from URL, skipping cloud delete."
      );
    }

    // Delete the DB record
    const deleteSql = isAdmin
      ? "DELETE FROM report_photos WHERE photo_id = ?"
      : "DELETE FROM report_photos WHERE photo_id = ? AND user_id = ?";
    const deleteParams: any[] = isAdmin
      ? [photo_id]
      : [photo_id, authUser?.user_id];
    const [delRes] = await db.promise().query(deleteSql, deleteParams);
    const affected = (delRes as any).affectedRows || 0;

    if (affected === 0) {
      res.status(404).json({ error: "Fotoja nuk egziston" });
      return;
    }

    res.status(200).json({ message: "Fotoja u fshi me sukses" });
  } catch (err) {
    console.error("Error deleting report photo:", err);
    res.status(500).json({ error: "Server error" });
  }
};
