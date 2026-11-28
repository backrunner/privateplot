import { asc, eq } from "drizzle-orm";
import { z } from "astro/zod";
import type { D1Database } from "@cloudflare/workers-types";
import { getDb } from "../db/index";
import { friendLinks, type FriendLink } from "../db/schema";

/** Trim strings and treat blank strings as an absent value. */
const blankToNull = (value: unknown): unknown => (typeof value === "string" ? value.trim() || null : value);

const httpUrl = z.url({ protocol: /^https?$/, error: "Must be an http(s) URL" });

const friendLinkFields = {
  name: z.preprocess(blankToNull, z.string({ error: "Name is required" }).max(100)),
  url: z.preprocess(blankToNull, httpUrl),
  description: z.preprocess(blankToNull, z.string().max(500).nullish()),
  avatar: z.preprocess(blankToNull, httpUrl.nullish()),
  status: z.enum(["active", "inactive"]),
};

export const createFriendLinkSchema = z.object({
  ...friendLinkFields,
  status: friendLinkFields.status.default("active"),
});

export const updateFriendLinkSchema = z
  .object(friendLinkFields)
  .partial()
  .refine((data) => Object.keys(data).length > 0, "At least one field is required");

export type CreateFriendLinkInput = z.infer<typeof createFriendLinkSchema>;
export type UpdateFriendLinkInput = z.infer<typeof updateFriendLinkSchema>;

export class FriendLinkService {
  private db: ReturnType<typeof getDb>;

  public constructor(d1: D1Database) {
    this.db = getDb(d1);
  }

  /**
   * List every friend link, oldest first.
   */
  public async getAll(): Promise<FriendLink[]> {
    return await this.db.select().from(friendLinks).orderBy(asc(friendLinks.createdDate), asc(friendLinks.id));
  }

  /**
   * List the friend links shown on the public links page, oldest first.
   */
  public async getActive(): Promise<FriendLink[]> {
    return await this.db
      .select()
      .from(friendLinks)
      .where(eq(friendLinks.status, "active"))
      .orderBy(asc(friendLinks.createdDate), asc(friendLinks.id));
  }

  /**
   * Find a friend link by id.
   */
  public async getById(id: string): Promise<FriendLink | undefined> {
    const [link] = await this.db.select().from(friendLinks).where(eq(friendLinks.id, id)).limit(1);
    return link;
  }

  /**
   * Create a friend link from validated input.
   */
  public async create(data: CreateFriendLinkInput): Promise<FriendLink> {
    const [link] = await this.db.insert(friendLinks).values(data).returning();
    return link;
  }

  /**
   * Update a friend link from validated input.
   * @returns The updated link, or undefined when it does not exist
   */
  public async update(id: string, data: UpdateFriendLinkInput): Promise<FriendLink | undefined> {
    const [link] = await this.db
      .update(friendLinks)
      .set({ ...data, updatedDate: new Date() })
      .where(eq(friendLinks.id, id))
      .returning();
    return link;
  }

  /**
   * Delete a friend link.
   * @returns Whether a link was deleted
   */
  public async delete(id: string): Promise<boolean> {
    const deleted = await this.db.delete(friendLinks).where(eq(friendLinks.id, id)).returning({ id: friendLinks.id });
    return deleted.length > 0;
  }
}
