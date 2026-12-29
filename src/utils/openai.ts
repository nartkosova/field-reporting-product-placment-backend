import OpenAI from "openai";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

export const askOpenAI = async (input: string): Promise<string> => {
  const completion = await openai.chat.completions.create({
    model: "gpt-3.5-turbo",
    temperature: 0.7,
    messages: [{ role: "user", content: input }],
  });
  return completion.choices[0]?.message.content ?? "";
};
