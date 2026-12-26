import "./style.css";
export const metadata = {
  title: "DataPilot · 数据分析工作台",
  description: "用中文探索电商数据",
};
export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN">
      <body>{children}</body>
    </html>
  );
}
