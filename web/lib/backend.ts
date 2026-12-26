const localBackend = "http://127.0.0.1:8000";
const productionBackend = "https://twiggy-genie-xv14.onrender.com";

export const backendBase = (process.env.BACKEND_URL || (process.env.VERCEL ? productionBackend : localBackend)).replace(/\/+$/, "");
