import { Request, Response } from "express";
import { askOpenAI } from "../utils/openai";

export const getAIResponse = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const { input } = req.body;
    if (!input) {
      res.status(400).json({ error: "Input is required" });
      return;
    }

    const message = await askOpenAI(input);

    res.json({ message });
  } catch (error) {
    console.error("Error with AI response:", error);
    res.status(500).json({ error: "Internal Server Error" });
  }
};
