"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "../../../context/auth";
import { admin, resizedMediaUrl, type BlogCoverStatus, type BlogPost } from "../../../lib/api";
import { adminStyles } from "../admin-styles";
import { AdminTabs } from "../AdminTabs";

const s: Record<string, React.CSSProperties> = {
  item: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "flex-start",
    padding: "16px 0",
    borderBottom: "1px solid #313131",
  },
  cover: { width: 64, height: 44, borderRadius: 6, objectFit: "cover" as const, background: "#1e1e1e", flexShrink: 0, marginRight: 14 },
  coverPlaceholder: { width: 64, height: 44, borderRadius: 6, background: "#1e1e1e", flexShrink: 0, marginRight: 14 },
  info: { flex: 1, minWidth: 0 },
  title: { color: "#fff", fontSize: 14, fontWeight: "bold" as const, marginBottom: 6 },
  meta: { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" as const, marginBottom: 6 },
  tags: { display: "flex", gap: 6, flexWrap: "wrap" as const },
  tag: { background: "rgba(249,91,173,0.2)", color: "#f95bad", padding: "2px 10px", borderRadius: 12, fontSize: 11 },
  badgePub: { background: "rgba(193,240,170,0.15)", color: "#c1f0aa", padding: "2px 10px", borderRadius: 12, fontSize: 11 },
  badgeDraft: { background: "rgba(150,150,150,0.15)", color: "#969696", padding: "2px 10px", borderRadius: 12, fontSize: 11 },
  date: { color: "#848484", fontSize: 11 },
  actions: { display: "flex", gap: 8, marginLeft: 16, flexShrink: 0 },
};

export default function AdminBlogPage() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [posts, setPosts] = useState<BlogPost[]>([]);
  const [error, setError] = useState("");
  const [covers, setCovers] = useState<BlogCoverStatus | null>(null);

  const load = () => {
    admin.getBlogPosts().then(setPosts).catch(() => {});
  };

  useEffect(() => {
    if (loading || user?.role !== "admin") return;
    load();
    admin.getBlogCovers().then(setCovers).catch(() => {});
  }, [loading, user]);

  // Пока рисуются обложки — следим за очередью и подставляем готовые.
  const coversBusy = !!covers && (covers.queued > 0 || covers.currentId !== null);
  useEffect(() => {
    if (!coversBusy) return;
    let missing = covers?.missing;
    const timer = setInterval(async () => {
      const next = await admin.getBlogCovers().catch(() => null);
      if (!next) return;
      if (next.missing !== missing || (!next.queued && !next.currentId)) load();
      missing = next.missing;
      setCovers(next);
    }, 5000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coversBusy]);

  if (loading) return <div style={adminStyles.page}><p style={{ color: "#aaa" }}>Загрузка...</p></div>;
  if (!user || user.role !== "admin") {
    return (
      <div style={adminStyles.page}>
        <div style={adminStyles.card}>
          <h1 style={adminStyles.title}>Доступ запрещён</h1>
          <p style={{ color: "#aaa" }}>Требуются права администратора.</p>
          <Link href="/" style={adminStyles.link}>На главную</Link>
        </div>
      </div>
    );
  }

  const runCovers = async (action: () => Promise<BlogCoverStatus>) => {
    setError("");
    try {
      setCovers(await action());
    } catch (err: any) {
      setError(err.message);
    }
  };

  const handleMissingCovers = () => {
    if (!covers || !confirm(`Нарисовать обложки для записей без картинки: ${covers.missing}? Каждая — одна платная генерация.`)) return;
    void runCovers(() => admin.generateBlogCovers());
  };

  const handleDelete = async (id: string) => {
    if (!confirm("Удалить эту запись?")) return;
    try {
      await admin.deleteBlogPost(id);
      load();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div style={adminStyles.page}>
      <div style={adminStyles.container}>
        <AdminTabs active="blog" />

        <div style={adminStyles.card}>
          <div style={adminStyles.headerRow}>
            <h2 style={adminStyles.title}>Записи блога</h2>
            <button onClick={() => router.push("/admin/blog/new")} style={adminStyles.button}>
              + Создать запись
            </button>
          </div>

          {error && <div style={adminStyles.error}>{error}</div>}

          {covers && (coversBusy || covers.missing > 0) && (
            <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", marginBottom: 12, color: "#aaa", fontSize: 13 }}>
              {coversBusy ? (
                <>
                  <span>Рисуются обложки, осталось: {covers.queued + (covers.currentId ? 1 : 0)}</span>
                  <button onClick={() => runCovers(() => admin.stopBlogCovers())} style={adminStyles.btnSmall}>Остановить</button>
                </>
              ) : (
                <>
                  <span>Без обложки: {covers.missing}. Новые записи получают её автоматически.</span>
                  <button onClick={handleMissingCovers} style={adminStyles.btnSmall}>Нарисовать недостающие</button>
                </>
              )}
              {covers.lastError && <span style={{ color: "#e36466" }}>Ошибка: {covers.lastError}</span>}
            </div>
          )}

          {posts.length === 0 ? (
            <p style={{ color: "#848484" }}>Записей пока нет. Создайте первую.</p>
          ) : (
            <div>
              {posts.map((p) => {
                const cover = resizedMediaUrl(p.coverImageUrl, { w: 200 });
                return (
                  <div key={p.id} style={s.item}>
                    {cover ? (
                      <img src={cover} alt={p.title} style={s.cover} loading="lazy" decoding="async" />
                    ) : (
                      <div style={s.coverPlaceholder} />
                    )}
                    <div style={s.info}>
                      <div style={s.title}>{p.title}</div>
                      <div style={s.meta}>
                        <span style={p.isPublished ? s.badgePub : s.badgeDraft}>
                          {p.isPublished ? "Опубликовано" : "Черновик"}
                        </span>
                        {p.category && <span style={s.tag}>{p.category}</span>}
                        <span style={s.date}>{new Date(p.createdAt).toLocaleDateString()}</span>
                        <span style={s.date}>/{p.slug}</span>
                      </div>
                      <div style={s.tags}>
                        {p.tags.map((t) => (
                          <span key={t} style={s.tag}>{t}</span>
                        ))}
                      </div>
                    </div>
                    <div style={s.actions}>
                      <button
                        onClick={() => runCovers(() => admin.regenerateBlogCover(p.id))}
                        style={adminStyles.btnSmall}
                        disabled={covers?.currentId === p.id}
                        title="Нарисовать обложку по тексту записи; текущая будет заменена"
                      >
                        {covers?.currentId === p.id ? "Рисуется..." : "Новая обложка"}
                      </button>
                      <button onClick={() => router.push(`/admin/blog/${p.id}`)} style={adminStyles.btnSmall}>
                        Изменить
                      </button>
                      <button
                        onClick={() => handleDelete(p.id)}
                        style={{ ...adminStyles.btnSmall, color: "#e36466" }}
                      >
                        Удалить
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
