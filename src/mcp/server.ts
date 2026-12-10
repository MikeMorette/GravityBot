import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema
} from "@modelcontextprotocol/sdk/types.js";

export type McpToolName =
  | "tg_send_file"
  | "tg_send_photo"
  | "tg_notify"
  | "tg_ask_user"
  | "tg_status";

export type McpToolExecutor = (
  tool: McpToolName,
  args: Record<string, unknown>
) => Promise<string>;

export function createGravityMcpServer(executor: McpToolExecutor): Server {
  const server = new Server(
    {
      name: "gravity-bot-bridge",
      version: "0.1.0"
    },
    {
      capabilities: {
        tools: {}
      }
    }
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    return {
      tools: [
        {
          name: "tg_send_file",
          description:
            "Send a local file (PDF, report, source code, archive, etc.) to the user's connected Telegram chat or conversation topic.",
          inputSchema: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Absolute path to the local file to upload to Telegram."
              },
              caption: {
                type: "string",
                description: "Optional caption shown under the file."
              },
              conversationId: {
                type: "string",
                description: "Optional Antigravity conversation ID for topic routing."
              }
            },
            required: ["path"]
          }
        },
        {
          name: "tg_send_photo",
          description:
            "Send a local image or screenshot (.png, .jpg, .webp) directly to the user's Telegram chat.",
          inputSchema: {
            type: "object",
            properties: {
              path: {
                type: "string",
                description: "Absolute path to the image file."
              },
              caption: {
                type: "string",
                description: "Optional caption shown under the image."
              },
              conversationId: {
                type: "string",
                description: "Optional Antigravity conversation ID for topic routing."
              }
            },
            required: ["path"]
          }
        },
        {
          name: "tg_notify",
          description:
            "Send a concise Markdown notification or progress update directly to the user in Telegram.",
          inputSchema: {
            type: "object",
            properties: {
              message: {
                type: "string",
                description: "Message text (Markdown supported)."
              },
              conversationId: {
                type: "string",
                description: "Optional Antigravity conversation ID for topic routing."
              }
            },
            required: ["message"]
          }
        },
        {
          name: "tg_ask_user",
          description:
            "Ask the user a question in Telegram (optionally with inline choice buttons) and wait for their reply.",
          inputSchema: {
            type: "object",
            properties: {
              question: {
                type: "string",
                description: "Question to ask the user in Telegram."
              },
              options: {
                type: "array",
                items: { type: "string" },
                description: "Optional inline button choices."
              },
              timeoutSeconds: {
                type: "number",
                description: "Seconds to wait for a response (default 120, max 600)."
              },
              conversationId: {
                type: "string",
                description: "Optional Antigravity conversation ID."
              }
            },
            required: ["question"]
          }
        },
        {
          name: "tg_status",
          description:
            "Return live health and connection status of GravityBot (Telegram, ConversationService, optional CDP driver, STT).",
          inputSchema: {
            type: "object",
            properties: {}
          }
        }
      ]
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name as McpToolName;
    const args = (request.params.arguments ?? {}) as Record<string, unknown>;

    const validTools: McpToolName[] = [
      "tg_send_file",
      "tg_send_photo",
      "tg_notify",
      "tg_ask_user",
      "tg_status"
    ];

    if (!validTools.includes(toolName)) {
      return {
        isError: true,
        content: [{ type: "text", text: `Unknown tool: ${toolName}` }]
      };
    }

    try {
      const text = await executor(toolName, args);
      return {
        content: [{ type: "text", text }]
      };
    } catch (err) {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: err instanceof Error ? err.message : String(err)
          }
        ]
      };
    }
  });

  return server;
}

export async function startMcpStdioServer(
  executor: McpToolExecutor
): Promise<{ close: () => Promise<void> }> {
  const server = createGravityMcpServer(executor);
  const transport = new StdioServerTransport();
  await server.connect(transport);
  return {
    close: async () => {
      await server.close();
    }
  };
}
