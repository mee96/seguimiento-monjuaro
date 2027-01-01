import { Component, computed, input, linkedSignal } from '@angular/core';
import { label } from '../../shared/dates';
import { Point, layout, nearest } from './chart';

@Component({
  selector: 'app-line-chart',
  templateUrl: './line-chart.html',
  styleUrl: './line-chart.scss',
})
export class LineChart {
  readonly points = input.required<Point[]>();
  readonly name = input.required<string>();
  readonly unit = input.required<string>();
  readonly minimum = input.required<number>();
  protected readonly graph = computed(() => layout(this.points(), this.minimum()));
  protected readonly selection = linkedSignal(() => ({
    index: this.points().length - 1,
    announce: false,
  }));
  protected readonly current = computed(() => this.points()[this.selection().index]);
  protected readonly historical = computed(() => this.points().some((p) => p.historical));
  protected readonly markers = computed(() =>
    this.graph()
      .positions.map((position, i) => ({ ...position, i, historical: this.points()[i].historical }))
      .filter(
        (p) => p.i !== this.selection().index && (this.points().length <= 60 || p.historical),
      ),
  );
  protected readonly description = computed(() => {
    const points = this.points();
    return (
      this.name() +
      ', ' +
      points.length +
      (points.length === 1 ? ' punto, ' : ' puntos, ') +
      this.text(points[0]) +
      (points.length > 1 ? ' a ' + this.text(points[points.length - 1]) : '')
    );
  });
  protected date(day: string) {
    return label(day, { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  protected format(value: number) {
    return (
      value.toLocaleString('es-ES', { minimumFractionDigits: 1, maximumFractionDigits: 2 }) +
      ' ' +
      this.unit()
    );
  }
  protected text(p: Point) {
    return this.date(p.day) + (p.time ? ' · ' + p.time : '') + ' · ' + this.format(p.value);
  }
  protected move(delta: number) {
    this.selection.set({ index: this.selection().index + delta, announce: true });
  }
  private lastPointer?: { x: number; y: number };
  protected point(event: PointerEvent) {
    // WebKit can redispatch a stationary pointer after a layout change.
    // Keep keyboard and zone selections until the pointer actually moves.
    const { clientX: x, clientY: y } = event;
    if (event.type === 'pointermove' && this.lastPointer?.x === x && this.lastPointer.y === y)
      return;
    this.lastPointer = { x, y };
    const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
    const index = nearest(this.graph().positions, (100 * (event.clientX - rect.left)) / rect.width);
    if (index !== this.selection().index) this.selection.set({ index, announce: false });
  }
}
