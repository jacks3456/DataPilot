import { useEffect, useRef } from "react";
import { init, use, graphic } from "echarts/core";
import { GridComponent, TooltipComponent } from "echarts/components";
import { LineChart, BarChart, PieChart } from "echarts/charts";
import { SVGRenderer } from "echarts/renderers";
import { Answer, presentation } from "./model";
use([
  GridComponent,
  TooltipComponent,
  LineChart,
  BarChart,
  PieChart,
  SVGRenderer,
]);
export default function Chart({ answer: a }: { answer: Answer }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const { mode, labels, numbers, delta } = presentation(a);
    const line = mode === "line",
      blue = "#3568ef",
      unit = a.file ? a.unit : a.unit === "分" ? "元" : "笔";
    const chart = init(el.current!, undefined, { renderer: "svg" });
    const big = Math.max(...numbers.map(Math.abs)) >= 100000;
    const tick = (n: number) =>
      big ? +(n / 10000).toFixed(2) + "万" : n.toLocaleString();
    if (mode === "pie") {
      chart.setOption({
        tooltip: {
          trigger: "item",
          renderMode: "richText",
          formatter: "{b}  {c}（{d}%）",
        },
        series: [
          {
            type: "pie",
            radius: ["37%", "68%"],
            avoidLabelOverlap: true,
            label: { formatter: "{b}  {d}%", overflow: "truncate", width: 110 },
            itemStyle: { borderColor: "#fff", borderWidth: 2, borderRadius: 4 },
            data: labels.map((name, i) => ({ name, value: numbers[i] })),
          },
        ],
      });
    } else
      chart.setOption({
        animationDuration: 430,
        grid: { top: 20, bottom: 32, left: 64, right: 24 },
        tooltip: {
          trigger: "axis",
          renderMode: "richText",
          axisPointer: { type: line ? "line" : "shadow" },
          valueFormatter: (v: number) =>
            v.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) +
            " " +
            unit,
        },
        xAxis: {
          type: "category",
          data: labels,
          boundaryGap: !line,
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: { color: "#727e93", margin: 13, hideOverlap: true },
        },
        yAxis: {
          type: "value",
          scale: line,
          splitNumber: 5,
          axisLabel: { color: "#727e93", formatter: tick, margin: 12 },
          splitLine: { lineStyle: { color: "#e3e8f1", type: "dashed" } },
        },
        series: [
          line
            ? {
                type: "line",
                smooth: 0.2,
                smoothMonotone: "x",
                data: numbers,
                symbol: "circle",
                symbolSize: 7,
                showSymbol: labels.length < 32,
                lineStyle: { width: 3, color: blue },
                itemStyle: { color: "#fff", borderColor: blue, borderWidth: 2 },
                areaStyle: {
                  color: new graphic.LinearGradient(0, 0, 0, 1, [
                    { offset: 0, color: "#89b1ff99" },
                    { offset: 1, color: "#e7efff33" },
                  ]),
                },
              }
            : {
                type: "bar",
                barMaxWidth: 66,
                data: numbers.map((v) => ({
                  value: v,
                  itemStyle: {
                    color: v < 0 ? "#ea795d" : delta ? "#159e85" : blue,
                    borderRadius: 5,
                  },
                })),
              },
        ],
      });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(el.current!);
    return () => {
      observer.disconnect();
      chart.dispose();
    };
  }, [a]);
  return (
    <div
      ref={el}
      className="chart"
      role="img"
      aria-label={presentation(a).summary}
    />
  );
}
