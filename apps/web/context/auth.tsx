"use client";

/**
 * @file apps/web/context/auth.tsx
 * @description React-контекст аутентификации для Next.js приложения.
 *
 * Предоставляет глобальное состояние авторизации через Context API:
 * - Текущий профиль пользователя (или null если не авторизован)
 * - Флаг загрузки (loading: true пока не проверена авторизация)
 * - Методы login, register, logout, refreshProfile
 *
 * Жизненный цикл:
 * 1. AuthProvider монтируется в корне приложения
 * 2. useEffect проверяет наличие токенов через auth.isAuthenticated()
 * 3. Если токены есть — загружает профиль через GET /users/me
 * 4. loading: false устанавливается после первой проверки (успех или нет)
 *
 * Использование:
 * - Оборачиваете приложение в <AuthProvider>
 * - В компонентах вызываете хук useAuth()
 * - useAuth() бросает ошибку если вызван вне AuthProvider
 *
 * Токены:
 * - Хранятся в localStorage (через lib/api.ts saveTokens/clearTokens)
 * - Refresh Token Rotation происходит прозрачно в apiFetch при 401
 *
 * @example
 * // В _app.tsx или layout.tsx:
 * <AuthProvider>
 *   <App />
 * </AuthProvider>
 *
 * // В компоненте:
 * const { user, loading, login, logout } = useAuth();
 */

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import { auth as authApi, getTokenUserId, users, type UserProfile } from "../lib/api";

/**
 * Значение контекста аутентификации.
 * Передаётся всем потомкам через AuthProvider.
 */
interface AuthContextValue {
  /** Профиль текущего пользователя. null если не авторизован. */
  user: UserProfile | null;
  /** true пока идёт начальная проверка авторизации (первый mount). */
  loading: boolean;
  /**
   * Выполняет вход: вызывает POST /auth/login, сохраняет токены,
   * затем загружает профиль через GET /users/me.
   */
  login: (email: string, password: string, turnstileToken?: string) => Promise<void>;
  /**
   * Регистрирует нового пользователя: POST /auth/register,
   * сохраняет токены, загружает профиль.
   */
  register: (email: string, password: string, turnstileToken?: string, isAdult?: boolean, marketingOptIn?: boolean) => Promise<{ message: string }>;
  /**
   * Выполняет выход: инвалидирует refresh token на сервере,
   * очищает localStorage, устанавливает user = null.
   */
  logout: () => Promise<void>;
  /**
   * Перезагружает профиль пользователя из API.
   * Вызывается после обновления профиля (смена ника, аватара и т.д.).
   */
  refreshProfile: () => Promise<void>;
}

/** React Context с начальным значением null (проверяется в useAuth). */
const AuthContext = createContext<AuthContextValue | null>(null);

/** Ключ localStorage для кеша профиля (stale-while-revalidate). */
const PROFILE_CACHE_KEY = "userProfile";

/**
 * Читает закешированный профиль из localStorage.
 * Возвращает null на сервере (SSR), если кеша нет/он битый или он остался
 * от другого аккаунта (например, токены заменило подтверждение почты).
 */
function readCachedProfile(): UserProfile | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = localStorage.getItem(PROFILE_CACHE_KEY);
    const profile = raw ? (JSON.parse(raw) as UserProfile) : null;
    return profile && profile.id === getTokenUserId() ? profile : null;
  } catch {
    return null;
  }
}

/** Сохраняет/очищает кеш профиля в localStorage. */
function writeCachedProfile(profile: UserProfile | null) {
  if (typeof window === "undefined") return;
  try {
    if (profile) localStorage.setItem(PROFILE_CACHE_KEY, JSON.stringify(profile));
    else localStorage.removeItem(PROFILE_CACHE_KEY);
  } catch {
    /* квота/приватный режим — кеш не критичен */
  }
}

/**
 * Провайдер аутентификации.
 *
 * Оборачивает приложение и делает AuthContext доступным для всех потомков.
 * При монтировании проверяет localStorage и загружает профиль если есть токены.
 *
 * @param {{ children: React.ReactNode }} props
 */
export function AuthProvider({ children }: { children: React.ReactNode }) {
  /** Профиль пользователя или null */
  const [user, setUser] = useState<UserProfile | null>(null);
  /** Флаг начальной загрузки (true до первой проверки авторизации) */
  const [loading, setLoading] = useState(true);

  /**
   * Загружает/обновляет профиль из API.
   * При ошибке (истёкший токен, 401) устанавливает user = null.
   * useCallback для стабильной ссылки (используется в useEffect deps).
   */
  const refreshProfile = useCallback(async () => {
    try {
      const profile = await users.getProfile();
      setUser(profile);
      writeCachedProfile(profile);
    } catch {
      setUser(null);
      writeCachedProfile(null);
    }
  }, []);

  /**
   * Тихое обновление профиля при возврате на вкладку (не чаще раза в минуту):
   * подписка, активированная вебхуком оплаты позже, подхватится без перезагрузки
   * (например, кнопка «Стать Premium» исчезнет). Ошибки не разлогинивают.
   */
  const lastSilentRefresh = useRef(0);
  useEffect(() => {
    if (!user) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastSilentRefresh.current < 60_000) return;
      lastSilentRefresh.current = Date.now();
      users
        .getProfile()
        .then((profile) => {
          setUser(profile);
          writeCachedProfile(profile);
        })
        .catch(() => undefined);
    };
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("focus", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("focus", onVisible);
    };
  }, [user]);

  /**
   * Часовой пояс браузера → профиль (тихие часы инициативных сообщений).
   * Отправляется, только если отличается от сохранённого.
   */
  useEffect(() => {
    if (!user) return;
    let tz: string | undefined;
    try {
      tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      tz = undefined;
    }
    if (!tz || tz === user.timezone) return;
    users
      .updateProfile({ timezone: tz })
      .then(() => setUser((prev) => (prev ? { ...prev, timezone: tz } : prev)))
      .catch(() => undefined);
  }, [user]);

  /**
   * Эффект инициализации: проверяет авторизацию при монтировании.
   * - Если accessToken в localStorage есть → загружает профиль
   * - Если нет → сразу снимает loading
   * finally(() => setLoading(false)) гарантирует снятие loading в любом случае.
   */
  useEffect(() => {
    if (authApi.isAuthenticated()) {
      // Stale-while-revalidate: мгновенно показываем закешированный профиль
      // (правильный UI сразу после гидрации, без мигания гость→залогинен),
      // затем в фоне актуализируем через GET /users/me.
      const cached = readCachedProfile();
      if (cached) setUser(cached);
      refreshProfile().finally(() => setLoading(false));
    } else {
      // Токена нет — на всякий случай чистим протухший кеш профиля.
      writeCachedProfile(null);
      setLoading(false);
    }
  }, [refreshProfile]);

  /**
   * Смена аккаунта в другой вкладке (вход, выход, подтверждение почты): токены
   * в localStorage общие, поэтому запросы этой вкладки уже идут от нового
   * аккаунта. Без синхронизации форма профиля показывала бы данные прежнего
   * аккаунта и сохраняла их в новый. Обычная ротация токена id не меняет.
   */
  const userId = user?.id ?? null;
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      // key === null — localStorage.clear()
      if (e.key !== null && e.key !== "accessToken" && e.key !== "refreshToken") return;
      const tokenUserId = getTokenUserId();
      if (tokenUserId === userId) return;
      setUser(null);
      if (tokenUserId) {
        setLoading(true);
        refreshProfile().finally(() => setLoading(false));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId, refreshProfile]);

  /**
   * Вход в систему.
   * Сохраняет токены в localStorage (через authApi.login),
   * затем загружает профиль (чтобы получить роль, подписку и т.д.).
   */
  const login = async (email: string, password: string, turnstileToken?: string) => {
    await authApi.login(email, password, turnstileToken);
    await refreshProfile();
  };

  /**
   * Регистрация нового пользователя.
   * Аналогична login — сохраняет токены и загружает профиль.
   */
  const register = async (email: string, password: string, turnstileToken?: string, isAdult?: boolean, marketingOptIn?: boolean): Promise<{ message: string }> => {
    return authApi.register(email, password, turnstileToken, isAdult, marketingOptIn);
  };

  /**
   * Выход из системы.
   * Инвалидирует refresh token на сервере, очищает localStorage,
   * сбрасывает user в null (UI сразу показывает экран входа).
   */
  const logout = async () => {
    await authApi.logout();
    setUser(null);
    writeCachedProfile(null);
  };

  return (
    <AuthContext.Provider
      value={{ user, loading, login, register, logout, refreshProfile }}
    >
      {children}
    </AuthContext.Provider>
  );
}

/**
 * Хук для доступа к контексту аутентификации.
 *
 * @returns {AuthContextValue} Состояние и методы аутентификации
 * @throws {Error} Если вызван вне компонента, обёрнутого в AuthProvider
 *
 * @example
 * const { user, loading, login, logout } = useAuth();
 * if (loading) return <Spinner />;
 * if (!user) return <LoginPage />;
 */
export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
