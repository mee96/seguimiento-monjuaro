import { Component } from '@angular/core';
import { Icon, iconNames } from '../../shared/icon';
import { RecordStatus } from '../../shared/record-status';
import { ScreenHeader } from '../../shared/screen-header';

@Component({
  selector: 'app-styles',
  imports: [Icon, RecordStatus, ScreenHeader],
  templateUrl: './styles.html',
  styleUrl: './styles.scss',
})
export class Styles {
  protected readonly icons = iconNames;
}
