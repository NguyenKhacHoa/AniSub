import { NextResponse } from 'next/server';
import { createAdminClient } from '@/lib/supabase/server';
import { verifyWhitelistedUser } from '@/lib/auth/whitelist';
import {
  CATEGORY_COLOR_KEYS,
  DEFAULT_USER_CATEGORIES,
  type CategoryColorKey,
  type UserCategoryItem,
} from '@/types/workspace';

export const dynamic = 'force-dynamic';

function sanitizeColor(raw?: string | null): CategoryColorKey {
  if (raw && (CATEGORY_COLOR_KEYS as readonly string[]).includes(raw)) {
    return raw as CategoryColorKey;
  }
  return 'sky';
}

function isTablePermissionOrMissingError(msg?: string | null): boolean {
  if (!msg) return false;
  return /permission denied|does not exist|could not find the table/i.test(msg);
}

/**
 * GET /api/categories — Lấy danh sách thể loại tùy chỉnh của chính user đăng nhập.
 * Nếu user mới chưa có dòng nào trong `user_categories`, tự động khởi tạo bộ nhãn gợi ý mặc định.
 */
export async function GET() {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  const admin = createAdminClient();
  const res = await admin
    .from('user_categories')
    .select('id, name, color, sort_order')
    .eq('user_id', auth.userId)
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });

  if (res.error) {
    if (isTablePermissionOrMissingError(res.error.message)) {
      return NextResponse.json({
        categories: DEFAULT_USER_CATEGORIES.map((c, idx) => ({
          id: `default-${idx}`,
          name: c.name,
          color: c.color,
          sort_order: idx,
        })),
        localFallback: true,
        warning:
          'Bảng user_categories cần chạy SQL cấp quyền GRANT trên Supabase SQL Editor.',
      });
    }
    return NextResponse.json(
      { error: 'Không thể tải danh sách thể loại.' },
      { status: 500 },
    );
  }

  const rows = (res.data ?? []) as UserCategoryItem[];
  if (rows.length > 0) {
    return NextResponse.json({ categories: rows });
  }

  // Khởi tạo bộ nhãn gợi ý cho user mới đăng nhập lần đầu
  const seedPayload = DEFAULT_USER_CATEGORIES.map((c, idx) => ({
    user_id: auth.userId!,
    name: c.name,
    color: c.color,
    sort_order: idx,
  }));

  const insertRes = await admin
    .from('user_categories')
    .insert(seedPayload)
    .select('id, name, color, sort_order');

  if (insertRes.error) {
    return NextResponse.json({
      categories: DEFAULT_USER_CATEGORIES.map((c, idx) => ({
        id: `default-${idx}`,
        name: c.name,
        color: c.color,
        sort_order: idx,
      })),
    });
  }

  return NextResponse.json({
    categories: (insertRes.data ?? []) as UserCategoryItem[],
  });
}

/**
 * POST /api/categories — Thêm một thể loại mới cho user hiện tại.
 */
export async function POST(request: Request) {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: { name?: string; color?: string };
  try {
    body = (await request.json()) as { name?: string; color?: string };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const name = body.name?.trim().replace(/\s+/g, ' ');
  if (!name || name.length < 1 || name.length > 40) {
    return NextResponse.json(
      { error: 'Tên thể loại phải từ 1 đến 40 ký tự.' },
      { status: 400 },
    );
  }

  const color = sanitizeColor(body.color);
  const admin = createAdminClient();

  const existing = await admin
    .from('user_categories')
    .select('id, sort_order')
    .eq('user_id', auth.userId)
    .order('sort_order', { ascending: false })
    .limit(1);

  if (existing.error && isTablePermissionOrMissingError(existing.error.message)) {
    return NextResponse.json(
      {
        error:
          'Bảng user_categories chưa được cấp quyền trên Supabase. Hãy chạy câu lệnh SQL GRANT trong Supabase SQL Editor.',
      },
      { status: 503 },
    );
  }

  const nextOrder = ((existing.data?.[0]?.sort_order as number | undefined) ?? -1) + 1;

  const { data, error } = await admin
    .from('user_categories')
    .insert({
      user_id: auth.userId,
      name,
      color,
      sort_order: nextOrder,
    })
    .select('id, name, color, sort_order')
    .single();

  if (error) {
    const isDuplicate = error.code === '23505' || /duplicate|unique/i.test(error.message);
    return NextResponse.json(
      {
        error: isDuplicate
          ? `Thể loại "${name}" đã tồn tại.`
          : 'Không thể tạo thể loại mới.',
      },
      { status: isDuplicate ? 409 : 500 },
    );
  }

  return NextResponse.json({ ok: true, category: data });
}

/**
 * PATCH /api/categories — Đổi tên hoặc đổi màu thể loại của user hiện tại
 * (tự động đồng bộ tên mới sang `user_channels.assigned_categories` / `genre_tags` của chính user đó).
 */
export async function PATCH(request: Request) {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: { id?: string; name?: string; color?: string };
  try {
    body = (await request.json()) as { id?: string; name?: string; color?: string };
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const id = body.id?.trim();
  if (!id) {
    return NextResponse.json({ error: 'Thiếu id thể loại.' }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: current } = await admin
    .from('user_categories')
    .select('id, name, color')
    .eq('id', id)
    .eq('user_id', auth.userId)
    .maybeSingle();

  if (!current) {
    return NextResponse.json(
      { error: 'Không tìm thấy thể loại cần cập nhật.' },
      { status: 404 },
    );
  }

  const nextName = body.name?.trim().replace(/\s+/g, ' ') || current.name;
  if (nextName.length < 1 || nextName.length > 40) {
    return NextResponse.json(
      { error: 'Tên thể loại phải từ 1 đến 40 ký tự.' },
      { status: 400 },
    );
  }
  const nextColor = body.color ? sanitizeColor(body.color) : current.color;

  const { data: updated, error } = await admin
    .from('user_categories')
    .update({ name: nextName, color: nextColor })
    .eq('id', id)
    .eq('user_id', auth.userId)
    .select('id, name, color, sort_order')
    .single();

  if (error) {
    const isDuplicate = error.code === '23505' || /duplicate|unique/i.test(error.message);
    return NextResponse.json(
      {
        error: isDuplicate
          ? `Thể loại "${nextName}" đã tồn tại.`
          : 'Không thể cập nhật thể loại.',
      },
      { status: isDuplicate ? 409 : 500 },
    );
  }

  // Nếu đổi tên thể loại -> đồng bộ lại các kênh của chính user này đang gắn tên cũ
  if (nextName !== current.name) {
    const { data: userChs } = await admin
      .from('user_channels')
      .select('id, genre_tag, genre_tags, assigned_categories')
      .eq('user_id', auth.userId);

    for (const ch of userChs ?? []) {
      const assigned = Array.isArray(ch.assigned_categories)
        ? ch.assigned_categories
        : Array.isArray(ch.genre_tags)
          ? ch.genre_tags
          : ch.genre_tag
            ? [ch.genre_tag]
            : [];

      if (assigned.includes(current.name)) {
        const nextAssigned = Array.from(
          new Set(assigned.map((t) => (t === current.name ? nextName : t))),
        );
        await admin
          .from('user_channels')
          .update({
            assigned_categories: nextAssigned,
            genre_tags: nextAssigned,
            genre_tag: nextAssigned[0] ?? 'Chung',
          } as never)
          .eq('id', ch.id)
          .eq('user_id', auth.userId);
      }
    }
  }

  return NextResponse.json({ ok: true, category: updated });
}

/**
 * DELETE /api/categories — Xóa 1 thể loại của user hiện tại
 * và tự động gỡ nhãn đó khỏi `user_channels` của chính user.
 */
export async function DELETE(request: Request) {
  const auth = await verifyWhitelistedUser();
  if (!auth.allowed || !auth.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  let body: { id?: string };
  try {
    body = (await request.json()) as { id?: string };
  } catch {
    const urlId = new URL(request.url).searchParams.get('id') ?? undefined;
    body = { id: urlId };
  }

  const id = body.id?.trim();
  if (!id) {
    return NextResponse.json({ error: 'Thiếu id thể loại.' }, { status: 400 });
  }

  const admin = createAdminClient();
  const { data: current } = await admin
    .from('user_categories')
    .select('id, name')
    .eq('id', id)
    .eq('user_id', auth.userId)
    .maybeSingle();

  if (!current) {
    return NextResponse.json(
      { error: 'Không tìm thấy thể loại cần xóa.' },
      { status: 404 },
    );
  }

  const { error } = await admin
    .from('user_categories')
    .delete()
    .eq('id', id)
    .eq('user_id', auth.userId);

  if (error) {
    return NextResponse.json(
      { error: 'Không thể xóa thể loại.' },
      { status: 500 },
    );
  }

  // Gỡ nhãn đã xóa khỏi các kênh của chính user
  const { data: userChs } = await admin
    .from('user_channels')
    .select('id, genre_tag, genre_tags, assigned_categories')
    .eq('user_id', auth.userId);

  for (const ch of userChs ?? []) {
    const assigned = Array.isArray(ch.assigned_categories)
      ? ch.assigned_categories
      : Array.isArray(ch.genre_tags)
        ? ch.genre_tags
        : ch.genre_tag
          ? [ch.genre_tag]
          : [];

    if (assigned.includes(current.name)) {
      const nextAssigned = assigned.filter((t) => t !== current.name);
      await admin
        .from('user_channels')
        .update({
          assigned_categories: nextAssigned,
          genre_tags: nextAssigned,
          genre_tag: nextAssigned[0] ?? 'Chung',
        } as never)
        .eq('id', ch.id)
        .eq('user_id', auth.userId);
    }
  }

  return NextResponse.json({ ok: true, deletedId: id, deletedName: current.name });
}
