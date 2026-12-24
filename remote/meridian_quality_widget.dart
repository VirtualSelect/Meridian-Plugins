import 'package:flutter/material.dart';

import 'meridian_quality.dart';

/// Attaches to the existing dockable toolbar. The open panel also listens to
/// the model because it lives in an overlay, outside the toolbar's build tree.
class MeridianQualityButton extends StatelessWidget {
  const MeridianQualityButton({
    super.key,
    required this.changes,
    required this.read,
    required this.horizontal,
  });

  final Listenable changes;
  final MeridianQuality Function() read;
  final bool horizontal;

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.sizeOf(context).width;
    final scheme = Theme.of(context).colorScheme;
    return MenuAnchor(
      consumeOutsideTap: true,
      alignmentOffset: horizontal ? const Offset(0, 6) : Offset.zero,
      style: MenuStyle(
        backgroundColor: WidgetStatePropertyAll(scheme.surface),
        padding: const WidgetStatePropertyAll(EdgeInsets.zero),
        shape: WidgetStatePropertyAll(RoundedRectangleBorder(
          borderRadius: BorderRadius.circular(12),
          side: BorderSide(color: scheme.outlineVariant),
        )),
      ),
      menuChildren: [
        AnimatedBuilder(
          animation: changes,
          builder: (context, _) => _QualityPanel(read()),
        ),
      ],
      builder: (context, controller, _) => AnimatedBuilder(
        animation: changes,
        builder: (context, _) {
          final quality = read();
          final ms = quality.latency;
          final fps = quality.frameState ?? '${quality.decoded ?? "—"} FPS';
          final compact = !horizontal || width < 620;
          // Reserve each field independently so new measurements cannot move
          // unrelated controls under the pointer.
          final metrics = <(String, double)>[
            if (width >= 1180) ('Meridian', 59),
            (quality.route, 32),
            (ms == null ? '— ms' : '$ms ms', 52),
            if (width >= 760) (fps, 54),
            if (width >= 915) ('探测丢包 ${quality.lossText}', 90),
            if (width >= 1060) ('↓ ${quality.download ?? "—"}', 93),
          ];
          return Tooltip(
            message: '连接质量 · ${quality.label}',
            child: Semantics(
              button: true,
              label: '连接质量，${quality.label}，${quality.route}',
              child: InkWell(
                borderRadius: BorderRadius.circular(6),
                onTap: () =>
                    controller.isOpen ? controller.close() : controller.open(),
                child: SizedBox(
                  height: 32,
                  width: compact ? 32 : null,
                  child: Row(
                    mainAxisSize: MainAxisSize.min,
                    mainAxisAlignment: MainAxisAlignment.center,
                    children: [
                      if (!compact) const SizedBox(width: 8),
                      _Signal(quality.bars),
                      if (!compact) ...[
                        const SizedBox(width: 7),
                        for (final item in metrics) ...[
                          if (item != metrics.first)
                            SizedBox(
                                width: 12,
                                child: Center(
                                    child: Text('·',
                                        style:
                                            TextStyle(color: scheme.outline)))),
                          SizedBox(
                              width: item.$2,
                              child: FittedBox(
                                fit: BoxFit.scaleDown,
                                child: Text(item.$1,
                                    maxLines: 1,
                                    style: const TextStyle(
                                        fontSize: 12,
                                        fontWeight: FontWeight.w600,
                                        fontFeatures: [
                                          FontFeature.tabularFigures()
                                        ])),
                              )),
                        ],
                        const SizedBox(width: 3),
                        const Icon(Icons.keyboard_arrow_down_rounded, size: 15),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          );
        },
      ),
    );
  }
}

class _Signal extends StatelessWidget {
  const _Signal(this.count);
  final int count;

  @override
  Widget build(BuildContext context) {
    final color = switch (count) {
      1 => Theme.of(context).colorScheme.error,
      2 => const Color(0xffd59027),
      _ => const Color(0xff20ab76),
    };
    return Row(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.end,
      children: [
        for (int i = 0; i < 4; i++)
          Container(
            width: 3,
            height: 4 + i * 3.0,
            margin: const EdgeInsets.only(right: 1),
            decoration: BoxDecoration(
              color: i < count
                  ? color
                  : Theme.of(context).colorScheme.onSurface.withOpacity(.18),
              borderRadius: BorderRadius.circular(1),
            ),
          ),
      ],
    );
  }
}

class _QualityPanel extends StatelessWidget {
  const _QualityPanel(this.link);
  final MeridianQuality link;

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final muted = theme.colorScheme.onSurfaceVariant;
    final number = theme.textTheme.bodyMedium?.copyWith(
      fontFeatures: const [FontFeature.tabularFigures()],
      color: theme.colorScheme.onSurface,
      fontWeight: FontWeight.w600,
    );
    Widget metric(String name, String? value) => Padding(
          padding: const EdgeInsets.symmetric(vertical: 3),
          child: Row(children: [
            Text(name,
                style: theme.textTheme.bodyMedium?.copyWith(color: muted)),
            const SizedBox(width: 12),
            Expanded(
                child: Text(value == null || value.isEmpty ? '—' : value,
                    textAlign: TextAlign.end, style: number)),
          ]),
        );

    final scope = link.direct == true ? '本机 → 被控端' : '本机 → 中继服务器';
    final loss = link.samples == 0
        ? link.lossText
        : '${link.lossText}  (${link.misses}/${link.samples})';
    final route = [
      link.route,
      if (link.transport?.isNotEmpty == true && link.transport != 'Relay')
        link.transport
    ].join(' · ');
    return SizedBox(
      width: 298,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 14, 16, 16),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(children: [
              Expanded(child: Text('连接质量', style: theme.textTheme.titleSmall)),
              _Signal(link.bars),
              const SizedBox(width: 6),
              Text(link.label, style: number),
            ]),
            const Divider(height: 20),
            metric('连接方式', route),
            metric('会话延迟', link.latency == null ? null : '${link.latency} ms'),
            metric('延迟抖动', link.jitter == null ? null : '${link.jitter} ms'),
            metric('探测丢包率', loss),
            metric('接收速率', link.download),
            metric(
                '目标码率', link.bitrate == null ? null : '${link.bitrate} kbps'),
            const Divider(height: 18),
            metric('视频编码', link.codec),
            metric('分辨率', link.resolution),
            metric(
                '视频消息', link.received == null ? null : '${link.received} 条/秒'),
            metric('解码帧率', link.decoded == null ? null : '${link.decoded} FPS'),
            metric('最近解码', link.lastFrame),
            if (link.direct != null) ...[
              const SizedBox(height: 10),
              Text(
                  !link.canProbe
                      ? '此连接无法进行 ICMP 探测，信号根据会话延迟和抖动评估。'
                      : '$scope · 每 2 秒探测一次，按最近 ${MeridianQuality.window} 次 ICMP 请求的超时比例统计。',
                  style: theme.textTheme.bodySmall
                      ?.copyWith(color: muted, height: 1.5)),
            ],
          ],
        ),
      ),
    );
  }
}
