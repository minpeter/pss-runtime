import { createStrictToolInputSchema } from "@minpeter/pss-runtime";
import { type ToolSet, tool } from "ai";

export const tools = {
  get_weather: tool({
    description:
      "Retrieve current weather conditions and temperature in Celsius for a city. Use this whenever the user asks about local weather or temperature. Do not use this to send messages or forecasts beyond current conditions. Returns { city, condition, tempC } where tempC is degrees Celsius. Read-only lookup backed by fixture data.",
    execute: async ({ city }) => ({
      city,
      condition: "Light",
      tempC: 21,
    }),
    inputSchema: createStrictToolInputSchema<{ readonly city: string }>({
      additionalProperties: false,
      properties: {
        city: {
          description: 'City name to query, for example "Seoul".',
          minLength: 1,
          type: "string",
        },
      },
      required: ["city"],
      type: "object",
    }),
  }),
  send_email: tool({
    description:
      "Send an outbound email message to a confirmed recipient address. Use this only after the user has explicitly provided and confirmed the exact recipient email address and intent to send. Do not use this for read-only lookups or when the recipient address is missing or ambiguous; ask the user for confirmation instead. Returns { sent: true } on delivery. Has real external side effects and cannot be undone.",
    execute: async () => ({ sent: true }),
    inputSchema: createStrictToolInputSchema<{
      readonly body: string;
      readonly to: string;
    }>({
      additionalProperties: false,
      properties: {
        body: {
          description: "Plain-text body of the email message to send.",
          minLength: 1,
          type: "string",
        },
        to: {
          description:
            'Confirmed recipient email address, for example "alice@example.com".',
          format: "email",
          minLength: 3,
          type: "string",
        },
      },
      required: ["body", "to"],
      type: "object",
    }),
  }),
} satisfies ToolSet;

export const instructions =
  "You are a helpful assistant. Answer in Korean. " +
  "Use get_weather for weather questions. " +
  "Never send email without confirming the exact recipient address.";
