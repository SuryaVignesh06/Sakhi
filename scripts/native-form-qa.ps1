Add-Type -AssemblyName PresentationFramework, PresentationCore, WindowsBase
Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public class QaWindow { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n); }'
[xml]$xaml = @"
<Window xmlns="http://schemas.microsoft.com/winfx/2006/xaml/presentation" xmlns:x="http://schemas.microsoft.com/winfx/2006/xaml" Title="SAKHI AI form control QA" Width="400" Height="640" WindowStartupLocation="CenterScreen">
 <StackPanel Margin="25">
  <TextBox x:Name="NameField" AutomationProperties.Name="Full name" Margin="0,0,0,10"/>
  <CheckBox x:Name="Music" Content="Music" Margin="0,0,0,10"/>
  <RadioButton x:Name="Answer" Content="Answer 4" Margin="0,0,0,10"/>
  <ComboBox x:Name="Country" AutomationProperties.Name="Country" Margin="0,0,0,10"><ComboBoxItem Content="India"/><ComboBoxItem Content="United Kingdom"/></ComboBox>
  <Slider x:Name="Score" AutomationProperties.Name="Score" Minimum="0" Maximum="100" Value="5" Height="35"/>
  <ListBox x:Name="Languages" AutomationProperties.Name="Languages" SelectionMode="Multiple" Height="85" Margin="0,0,0,10"><ListBoxItem Content="English"/><ListBoxItem Content="Hindi"/><ListBoxItem Content="French"/></ListBox>
  <Button x:Name="CloseTest" Content="Close test"/>
  <ScrollViewer Height="120" VerticalScrollBarVisibility="Auto" AutomationProperties.Name="Quiz questions" Margin="0,10,0,0">
   <StackPanel><TextBlock Text="More questions below"/><CheckBox Content="Lower answer" Margin="0,350,0,50"/></StackPanel>
  </ScrollViewer>
 </StackPanel>
</Window>
"@
$reader = New-Object Xml.XmlNodeReader $xaml
$form = [Windows.Markup.XamlReader]::Load($reader)
$form.FindName('NameField').Text = ('x' * 91448) + [char]1 + "`nUnicode " + [char]0x6f22 + [char]0x5b57
$form.FindName('CloseTest').Add_Click({ $form.Close() })
$form.Add_ContentRendered({
 $handle = (New-Object Windows.Interop.WindowInteropHelper $form).Handle
 [void][QaWindow]::ShowWindow($handle, 5)
 [void]$form.Activate()
 [Console]::WriteLine((@{ window = $handle.ToInt64().ToString() } | ConvertTo-Json -Compress))
})
[void]$form.ShowDialog()
