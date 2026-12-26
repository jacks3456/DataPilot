const pages = process.env.NEXT_PUBLIC_PAGES === "1";
export default {
  devIndicators: false,
  ...(pages
    ? { output: "export", basePath: "/DataPilot", trailingSlash: true }
    : {
        async rewrites() {
          return [
            {
              source: "/api/:path*",
              destination: "http://127.0.0.1:8000/api/:path*",
            },
          ];
        },
      }),
};
